use std::{
    collections::{HashMap, HashSet},
    fs::File,
    io::{BufWriter, Write},
    path::PathBuf,
};

use anyhow::{Context, Result};
use clap::Parser;
use osmpbf::{Element, ElementReader, Way};
use serde::Serialize;

#[derive(Parser)]
#[command(about = "Convert an OSM PBF extract to a Route Clear bicycle graph")]
struct Args {
    #[arg(long)]
    input: PathBuf,
    #[arg(long)]
    output: PathBuf,
    #[arg(long)]
    overview: bool,
}

#[derive(Clone)]
struct RawWay {
    id: i64,
    refs: Vec<i64>,
    highway: String,
    surface: Option<String>,
    tunnel: bool,
    width_m: Option<f32>,
    lanes: Option<u8>,
    oneway: bool,
    reverse: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Graph {
    schema_version: u8,
    nodes: Vec<Node>,
    edges: Vec<Edge>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Node {
    id: i64,
    lat: f64,
    lon: f64,
    signal: bool,
    stop: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Edge {
    from: u32,
    to: u32,
    distance_m: f32,
    way_id: i64,
    highway: String,
    surface: Option<String>,
    tunnel: bool,
    width_m: Option<f32>,
    lanes: Option<u8>,
    start_bearing: u8,
    end_bearing: u8,
    hairpins: u8,
    #[serde(skip)]
    shape: Vec<(f64, f64)>,
}

fn highway_code(value: &str) -> u8 {
    match value {
        "trunk" => 1,
        "trunk_link" => 2,
        "primary" => 3,
        "primary_link" => 4,
        "secondary" => 5,
        "secondary_link" => 6,
        "tertiary" => 7,
        "tertiary_link" => 8,
        "unclassified" => 9,
        "residential" => 10,
        "living_street" => 11,
        "service" => 12,
        "road" => 13,
        "track" => 14,
        "path" => 15,
        "cycleway" => 16,
        "ferry" => 17,
        "footway" => 18,
        "pedestrian" => 19,
        "train" => 20,
        _ => 0,
    }
}

fn surface_code(value: Option<&str>) -> u8 {
    match value {
        Some("asphalt") => 1,
        Some("concrete") => 2,
        Some("paved") => 3,
        Some("concrete:plates") => 4,
        Some("gravel") => 5,
        Some("compacted") => 6,
        Some("unpaved") => 7,
        Some("ground") => 8,
        Some("dirt") => 9,
        _ => 0,
    }
}

fn write_binary(path: &PathBuf, nodes: &[Node], edges: &[Edge]) -> Result<()> {
    let mut out = BufWriter::new(File::create(path)?);
    out.write_all(b"RCG1")?;
    out.write_all(&(nodes.len() as u32).to_le_bytes())?;
    out.write_all(&(edges.len() as u32).to_le_bytes())?;
    for node in nodes {
        out.write_all(&node.id.to_le_bytes())?;
        out.write_all(&((node.lat * 10_000_000.0).round() as i32).to_le_bytes())?;
        out.write_all(&((node.lon * 10_000_000.0).round() as i32).to_le_bytes())?;
        out.write_all(&i16::MIN.to_le_bytes())?;
        out.write_all(&[u8::from(node.signal) | (u8::from(node.stop) << 1), 0])?;
    }
    for edge in edges {
        out.write_all(&edge.from.to_le_bytes())?;
        out.write_all(&edge.to.to_le_bytes())?;
        out.write_all(&((edge.distance_m * 10.0).round() as u32).to_le_bytes())?;
        out.write_all(&edge.way_id.to_le_bytes())?;
        out.write_all(&[
            highway_code(&edge.highway),
            surface_code(edge.surface.as_deref()) | (u8::from(edge.tunnel) << 7),
        ])?;
        let width = edge
            .width_m
            .map(|v| (v * 10.0).round() as i16)
            .unwrap_or(-1);
        out.write_all(&width.to_le_bytes())?;
        out.write_all(&[
            edge.lanes.unwrap_or(0),
            edge.start_bearing,
            edge.end_bearing,
            edge.hairpins,
        ])?;
    }
    out.flush()?;
    Ok(())
}

fn write_shapes(path: &PathBuf, edges: &[Edge]) -> Result<()> {
    let point_count: usize = edges.iter().map(|edge| edge.shape.len()).sum();
    let mut out = BufWriter::new(File::create(path)?);
    out.write_all(b"RCS1")?;
    out.write_all(&(edges.len() as u32).to_le_bytes())?;
    out.write_all(&(point_count as u32).to_le_bytes())?;
    let mut offset = 0_u32;
    out.write_all(&offset.to_le_bytes())?;
    for edge in edges {
        offset += edge.shape.len() as u32;
        out.write_all(&offset.to_le_bytes())?;
    }
    for edge in edges {
        for &(lat, lon) in &edge.shape {
            out.write_all(&((lat * 10_000_000.0).round() as i32).to_le_bytes())?;
            out.write_all(&((lon * 10_000_000.0).round() as i32).to_le_bytes())?;
            out.write_all(&i16::MIN.to_le_bytes())?;
            out.write_all(&[0, 0])?;
        }
    }
    out.flush()?;
    eprintln!("wrote {point_count} intermediate shape points");
    Ok(())
}

fn tag<'a>(way: &'a Way<'a>, key: &str) -> Option<&'a str> {
    way.tags().find_map(|(k, v)| (k == key).then_some(v))
}

fn bicycle_way(way: &Way<'_>, overview: bool) -> bool {
    if tag(way, "route") == Some("ferry") {
        return !matches!(tag(way, "bicycle"), Some("no" | "private"));
    }
    let Some(highway) = tag(way, "highway") else {
        return false;
    };
    if matches!(
        highway,
        "motorway" | "motorway_link" | "construction" | "proposed" | "raceway" | "steps"
    ) {
        return false;
    }
    if matches!(tag(way, "bicycle"), Some("no" | "private")) {
        return false;
    }
    if matches!(tag(way, "access"), Some("no" | "private"))
        && !matches!(
            tag(way, "bicycle"),
            Some("yes" | "designated" | "permissive")
        )
    {
        return false;
    }
    let allowed = matches!(
        highway,
        "trunk"
            | "trunk_link"
            | "primary"
            | "primary_link"
            | "secondary"
            | "secondary_link"
            | "tertiary"
            | "tertiary_link"
            | "unclassified"
            | "residential"
            | "living_street"
            | "service"
            | "road"
            | "track"
            | "path"
            | "cycleway"
            | "footway"
            | "pedestrian"
    );
    allowed
        && (!overview
            || matches!(
                highway,
                "trunk"
                    | "trunk_link"
                    | "primary"
                    | "primary_link"
                    | "secondary"
                    | "secondary_link"
                    | "tertiary"
                    | "tertiary_link"
                    | "service"
                    | "cycleway"
            )
            || matches!(highway, "path" | "footway" | "pedestrian"))
}

fn parse_number<T: std::str::FromStr>(value: Option<&str>) -> Option<T> {
    value?.split([';', ' ']).next()?.parse().ok()
}

fn extract_way(way: &Way<'_>, overview: bool) -> Option<RawWay> {
    if !bicycle_way(way, overview) {
        return None;
    }
    let highway = tag(way, "highway").unwrap_or("ferry").to_owned();
    let oneway_tag = tag(way, "oneway:bicycle").or_else(|| tag(way, "oneway"));
    let reverse = oneway_tag == Some("-1");
    let oneway = reverse || matches!(oneway_tag, Some("yes" | "1" | "true"));
    Some(RawWay {
        id: way.id(),
        refs: way.refs().collect(),
        highway,
        surface: tag(way, "surface").map(str::to_owned),
        tunnel: !matches!(tag(way, "tunnel"), None | Some("no")),
        width_m: parse_number(tag(way, "width")),
        lanes: parse_number(tag(way, "lanes")),
        oneway,
        reverse,
    })
}

fn haversine(a: (f64, f64), b: (f64, f64)) -> f32 {
    let radius = 6_371_000.0_f64;
    let dlat = (b.0 - a.0).to_radians();
    let dlon = (b.1 - a.1).to_radians();
    let value = (dlat / 2.0).sin().powi(2)
        + a.0.to_radians().cos() * b.0.to_radians().cos() * (dlon / 2.0).sin().powi(2);
    (2.0 * radius * value.sqrt().atan2((1.0 - value).sqrt())) as f32
}

fn bearing(a: (f64, f64), b: (f64, f64)) -> f64 {
    let dlon = (b.1 - a.1).to_radians();
    let a_lat = a.0.to_radians();
    let b_lat = b.0.to_radians();
    let y = dlon.sin() * b_lat.cos();
    let x = a_lat.cos() * b_lat.sin() - a_lat.sin() * b_lat.cos() * dlon.cos();
    y.atan2(x).to_degrees().rem_euclid(360.0)
}

fn encoded_bearing(value: f64) -> u8 {
    (value / 360.0 * 256.0).round() as u8
}

fn main() -> Result<()> {
    let args = Args::parse();
    let reader = ElementReader::from_path(&args.input)
        .with_context(|| format!("open {}", args.input.display()))?;
    let mut ways = Vec::new();
    let mut reference_counts: HashMap<i64, u16> = HashMap::new();
    reader
        .for_each(|element| {
            if let Element::Way(way) = element {
                if let Some(raw) = extract_way(&way, args.overview) {
                    for node_id in &raw.refs {
                        let count = reference_counts.entry(*node_id).or_default();
                        *count = count.saturating_add(1);
                    }
                    ways.push(raw);
                }
            }
        })
        .context("read ways")?;

    eprintln!(
        "selected {} ways referencing {} nodes",
        ways.len(),
        reference_counts.len()
    );
    let reader = ElementReader::from_path(&args.input)?;
    let mut coordinates: HashMap<i64, (f64, f64, bool, bool)> =
        HashMap::with_capacity(reference_counts.len());
    reader
        .for_each(|element| {
            if let Element::Node(node) = element {
                if reference_counts.contains_key(&node.id()) {
                    let mut signal = false;
                    let mut stop = false;
                    for (key, value) in node.tags() {
                        signal |= key == "highway" && value == "traffic_signals";
                        stop |= key == "highway" && value == "stop";
                    }
                    coordinates.insert(node.id(), (node.lat(), node.lon(), signal, stop));
                }
            } else if let Element::DenseNode(node) = element {
                if reference_counts.contains_key(&node.id()) {
                    let mut signal = false;
                    let mut stop = false;
                    for (key, value) in node.tags() {
                        signal |= key == "highway" && value == "traffic_signals";
                        stop |= key == "highway" && value == "stop";
                    }
                    coordinates.insert(node.id(), (node.lat(), node.lon(), signal, stop));
                }
            }
        })
        .context("read nodes")?;

    let mut route_node_ids = HashSet::new();
    for way in &ways {
        if let Some(first) = way.refs.first() {
            route_node_ids.insert(*first);
        }
        if let Some(last) = way.refs.last() {
            route_node_ids.insert(*last);
        }
    }
    for (&node_id, &count) in &reference_counts {
        if count > 1 {
            route_node_ids.insert(node_id);
        }
    }
    for (&node_id, &(_, _, signal, stop)) in &coordinates {
        if signal || stop {
            route_node_ids.insert(node_id);
        }
    }

    let mut ids: Vec<i64> = route_node_ids
        .into_iter()
        .filter(|id| coordinates.contains_key(id))
        .collect();
    ids.sort_unstable();
    let index: HashMap<i64, u32> = ids
        .iter()
        .enumerate()
        .map(|(i, id)| (*id, i as u32))
        .collect();
    let nodes: Vec<Node> = ids
        .iter()
        .map(|id| {
            let (lat, lon, signal, stop) = coordinates[id];
            Node {
                id: *id,
                lat,
                lon,
                signal,
                stop,
            }
        })
        .collect();
    let mut edges = Vec::new();
    for way in ways {
        let Some(&first_id) = way.refs.first() else {
            continue;
        };
        let mut segment_start = first_id;
        let mut segment_distance = 0.0_f32;
        let mut segment_bearings = Vec::new();
        let mut segment_points = Vec::new();
        for pair in way.refs.windows(2) {
            let (Some(&a), Some(&b)) = (coordinates.get(&pair[0]), coordinates.get(&pair[1]))
            else {
                continue;
            };
            segment_distance += haversine((a.0, a.1), (b.0, b.1));
            segment_bearings.push(bearing((a.0, a.1), (b.0, b.1)));
            segment_points.push((b.0, b.1));
            let segment_end = pair[1];
            if !index.contains_key(&segment_end) {
                continue;
            }
            let (Some(&from), Some(&to)) = (index.get(&segment_start), index.get(&segment_end))
            else {
                segment_start = segment_end;
                segment_distance = 0.0;
                segment_bearings.clear();
                segment_points.clear();
                continue;
            };
            if from != to && segment_distance > 0.0 {
                let start_bearing = *segment_bearings.first().unwrap_or(&0.0);
                let end_bearing = *segment_bearings.last().unwrap_or(&start_bearing);
                let hairpins = segment_bearings
                    .windows(2)
                    .filter(|pair| {
                        let change = ((pair[1] - pair[0] + 540.0) % 360.0) - 180.0;
                        change.abs() >= 80.0
                    })
                    .count()
                    .min(u8::MAX as usize) as u8;
                let shape = &segment_points[..segment_points.len().saturating_sub(1)];
                let edge = |from, to, reversed: bool| Edge {
                    from,
                    to,
                    distance_m: segment_distance,
                    way_id: way.id,
                    highway: way.highway.clone(),
                    surface: way.surface.clone(),
                    tunnel: way.tunnel,
                    width_m: way.width_m,
                    lanes: way.lanes,
                    start_bearing: encoded_bearing(if reversed {
                        end_bearing + 180.0
                    } else {
                        start_bearing
                    }),
                    end_bearing: encoded_bearing(if reversed {
                        start_bearing + 180.0
                    } else {
                        end_bearing
                    }),
                    hairpins,
                    shape: if reversed {
                        shape.iter().rev().copied().collect()
                    } else {
                        shape.to_vec()
                    },
                };
                if way.reverse {
                    edges.push(edge(to, from, true));
                } else {
                    edges.push(edge(from, to, false));
                    if !way.oneway {
                        edges.push(edge(to, from, true));
                    }
                }
            }
            segment_start = segment_end;
            segment_distance = 0.0;
            segment_bearings.clear();
            segment_points.clear();
        }
    }
    if args.overview {
        let backbone_nodes: HashSet<u32> = edges
            .iter()
            .filter(|edge| {
                matches!(
                    edge.highway.as_str(),
                    "trunk"
                        | "trunk_link"
                        | "primary"
                        | "primary_link"
                        | "secondary"
                        | "secondary_link"
                        | "tertiary"
                        | "tertiary_link"
                        | "cycleway"
                )
            })
            .flat_map(|edge| [edge.from, edge.to])
            .collect();
        let nearest = |point: (f64, f64)| -> Option<u32> {
            nodes
                .iter()
                .enumerate()
                .filter(|(node, _)| backbone_nodes.contains(&(*node as u32)))
                .min_by(|(_, a), (_, b)| {
                    haversine((a.lat, a.lon), point).total_cmp(&haversine((b.lat, b.lon), point))
                })
                .map(|(node, _)| node as u32)
        };
        if let (Some(aomori), Some(hakodate)) =
            (nearest((40.8275, 140.6935)), nearest((41.9047, 140.6487)))
        {
            let direction = bearing(
                (nodes[aomori as usize].lat, nodes[aomori as usize].lon),
                (nodes[hakodate as usize].lat, nodes[hakodate as usize].lon),
            );
            let link = |from, to, reversed: bool| Edge {
                from,
                to,
                distance_m: 148_800.0,
                way_id: -9,
                highway: "train".to_owned(),
                surface: None,
                tunnel: false,
                width_m: None,
                lanes: None,
                start_bearing: encoded_bearing(if reversed {
                    direction + 180.0
                } else {
                    direction
                }),
                end_bearing: encoded_bearing(if reversed {
                    direction + 180.0
                } else {
                    direction
                }),
                hairpins: 0,
                shape: Vec::new(),
            };
            edges.push(link(aomori, hakodate, false));
            edges.push(link(hakodate, aomori, true));
            eprintln!("added Shin-Aomori–Shin-Hakodate-Hokuto train transfer");
        }
    }
    edges.sort_unstable_by_key(|edge| (edge.from, edge.to));
    eprintln!(
        "writing {} nodes and {} directed edges",
        ids.len(),
        edges.len()
    );
    if args.output.extension().is_some_and(|ext| ext == "rcg") {
        write_binary(&args.output, &nodes, &edges)
            .with_context(|| format!("write {}", args.output.display()))?;
        write_shapes(&args.output.with_extension("rcs"), &edges)
            .with_context(|| format!("write shapes for {}", args.output.display()))?;
    } else {
        let file = File::create(&args.output)
            .with_context(|| format!("create {}", args.output.display()))?;
        serde_json::to_writer(
            BufWriter::new(file),
            &Graph {
                schema_version: 1,
                nodes,
                edges,
            },
        )?;
    }
    Ok(())
}
