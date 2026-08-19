use anyhow::{Context, Result, bail};
use clap::Parser;
use rayon::prelude::*;
use std::{
    collections::HashMap,
    fs,
    io::Cursor,
    path::{Path, PathBuf},
};

#[derive(Parser)]
#[command(about = "Embed GSI DEM elevations into an RCG graph")]
struct Args {
    #[arg(long)]
    input: PathBuf,
    #[arg(long)]
    output: PathBuf,
    #[arg(long)]
    shape_input: PathBuf,
    #[arg(long)]
    shape_output: PathBuf,
    #[arg(long, default_value = ".cache/gsi-dem-z10")]
    cache: PathBuf,
    #[arg(long, default_value_t = 10)]
    zoom: u8,
}

#[derive(Clone, Copy)]
struct Sample {
    target: Target,
    pixel_x: u16,
    pixel_y: u16,
}

#[derive(Clone, Copy)]
enum Target {
    Node(usize),
    Shape(usize),
}

fn tile_pixel(lat: f64, lon: f64, zoom: u8) -> ((u32, u32), (u16, u16)) {
    let scale = 2_f64.powi(zoom as i32);
    let world_x = (lon + 180.0) / 360.0 * scale;
    let latitude = lat.to_radians();
    let world_y =
        (1.0 - (latitude.tan() + 1.0 / latitude.cos()).ln() / std::f64::consts::PI) / 2.0 * scale;
    (
        (world_x.floor() as u32, world_y.floor() as u32),
        (
            ((world_x.fract() * 256.0) as u16).min(255),
            ((world_y.fract() * 256.0) as u16).min(255),
        ),
    )
}

fn fetch_tile(
    client: &reqwest::blocking::Client,
    cache: &Path,
    zoom: u8,
    x: u32,
    y: u32,
) -> Result<Vec<u8>> {
    let path = cache.join(format!("{x}-{y}.png"));
    if path.exists() {
        return fs::read(&path).with_context(|| format!("read {}", path.display()));
    }
    let url = format!("https://cyberjapandata.gsi.go.jp/xyz/dem_png/{zoom}/{x}/{y}.png");
    let response = client
        .get(&url)
        .send()
        .with_context(|| format!("GET {url}"))?;
    if response.status() == reqwest::StatusCode::NOT_FOUND {
        return Ok(Vec::new());
    }
    let bytes = response.error_for_status()?.bytes()?.to_vec();
    fs::write(&path, &bytes).with_context(|| format!("write {}", path.display()))?;
    Ok(bytes)
}

fn elevations(bytes: &[u8], samples: &[Sample]) -> Result<Vec<(Target, i16)>> {
    if bytes.is_empty() {
        return Ok(Vec::new());
    }
    let mut decoder = png::Decoder::new(Cursor::new(bytes));
    decoder.set_transformations(png::Transformations::EXPAND | png::Transformations::STRIP_16);
    let mut reader = decoder.read_info()?;
    let mut image = vec![0; reader.output_buffer_size()];
    let info = reader.next_frame(&mut image)?;
    let channels = match info.color_type {
        png::ColorType::Rgb => 3,
        png::ColorType::Rgba => 4,
        other => bail!("unexpected DEM PNG type {other:?}"),
    };
    let mut result = Vec::with_capacity(samples.len());
    for sample in samples {
        let offset = (usize::from(sample.pixel_y) * info.width as usize
            + usize::from(sample.pixel_x))
            * channels;
        let value = u32::from(image[offset]) * 65_536
            + u32::from(image[offset + 1]) * 256
            + u32::from(image[offset + 2]);
        if value == 8_388_608 {
            continue;
        }
        let centimeters = if value < 8_388_608 {
            value as i32
        } else {
            value as i32 - 16_777_216
        };
        result.push((
            sample.target,
            (centimeters as f64 / 10.0)
                .round()
                .clamp(i16::MIN as f64 + 1.0, i16::MAX as f64) as i16,
        ));
    }
    Ok(result)
}

fn main() -> Result<()> {
    let args = Args::parse();
    if args.input == args.output || args.shape_input == args.shape_output {
        bail!("input and output paths must differ");
    }
    fs::create_dir_all(&args.cache)?;
    let mut graph =
        fs::read(&args.input).with_context(|| format!("read {}", args.input.display()))?;
    if graph.len() < 12 || &graph[..4] != b"RCG1" {
        bail!("invalid RCG1 file");
    }
    let node_count = u32::from_le_bytes(graph[4..8].try_into()?) as usize;
    let edge_count = u32::from_le_bytes(graph[8..12].try_into()?) as usize;
    let mut shapes = fs::read(&args.shape_input)
        .with_context(|| format!("read {}", args.shape_input.display()))?;
    if shapes.len() < 12 || &shapes[..4] != b"RCS1" {
        bail!("invalid RCS1 file");
    }
    let shape_edge_count = u32::from_le_bytes(shapes[4..8].try_into()?) as usize;
    let shape_count = u32::from_le_bytes(shapes[8..12].try_into()?) as usize;
    if shape_edge_count != edge_count {
        bail!("RCG/RCS edge count mismatch");
    }
    let shape_base = 12 + (edge_count + 1) * 4;
    if shapes.len() != shape_base + shape_count * 12 {
        bail!("invalid RCS1 size");
    }
    let mut tiles: HashMap<(u32, u32), Vec<Sample>> = HashMap::new();
    for node in 0..node_count {
        let offset = 12 + node * 20;
        let lat = i32::from_le_bytes(graph[offset + 8..offset + 12].try_into()?) as f64 / 1e7;
        let lon = i32::from_le_bytes(graph[offset + 12..offset + 16].try_into()?) as f64 / 1e7;
        let (tile, pixel) = tile_pixel(lat, lon, args.zoom);
        tiles.entry(tile).or_default().push(Sample {
            target: Target::Node(node),
            pixel_x: pixel.0,
            pixel_y: pixel.1,
        });
    }
    for point in 0..shape_count {
        let offset = shape_base + point * 12;
        let lat = i32::from_le_bytes(shapes[offset..offset + 4].try_into()?) as f64 / 1e7;
        let lon = i32::from_le_bytes(shapes[offset + 4..offset + 8].try_into()?) as f64 / 1e7;
        let (tile, pixel) = tile_pixel(lat, lon, args.zoom);
        tiles.entry(tile).or_default().push(Sample {
            target: Target::Shape(point),
            pixel_x: pixel.0,
            pixel_y: pixel.1,
        });
    }
    eprintln!(
        "sampling {node_count} nodes and {shape_count} shape points from {} DEM tiles",
        tiles.len()
    );
    let client = reqwest::blocking::Client::builder()
        .user_agent("RouteClear graph builder")
        .build()?;
    let groups: Vec<_> = tiles.into_iter().collect();
    let values: Vec<Vec<(Target, i16)>> = groups
        .par_iter()
        .map(|((x, y), samples)| {
            elevations(
                &fetch_tile(&client, &args.cache, args.zoom, *x, *y)?,
                samples,
            )
        })
        .collect::<Result<_>>()?;
    let mut populated_nodes = 0usize;
    let mut populated_shapes = 0usize;
    for group in values {
        for (target, elevation) in group {
            match target {
                Target::Node(node) => {
                    let offset = 12 + node * 20 + 16;
                    graph[offset..offset + 2].copy_from_slice(&elevation.to_le_bytes());
                    populated_nodes += 1;
                }
                Target::Shape(point) => {
                    let offset = shape_base + point * 12 + 8;
                    shapes[offset..offset + 2].copy_from_slice(&elevation.to_le_bytes());
                    populated_shapes += 1;
                }
            }
        }
    }
    fs::write(&args.output, graph).with_context(|| format!("write {}", args.output.display()))?;
    fs::write(&args.shape_output, shapes)
        .with_context(|| format!("write {}", args.shape_output.display()))?;
    eprintln!(
        "embedded elevation for {populated_nodes}/{node_count} nodes and {populated_shapes}/{shape_count} shape points"
    );
    Ok(())
}
