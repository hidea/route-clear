use anyhow::{Context, Result};
use clap::Parser;
use osmpbf::{Element, ElementReader, RelMemberType};
use serde::Serialize;
use std::{fs::File, io::BufWriter, path::PathBuf};

#[derive(Parser)]
struct Args {
    #[arg(long)]
    input: PathBuf,
    #[arg(long)]
    output: PathBuf,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Restriction {
    from_way: i64,
    via_node: i64,
    to_way: i64,
    only: bool,
}

fn main() -> Result<()> {
    let args = Args::parse();
    let reader = ElementReader::from_path(&args.input)
        .with_context(|| format!("open {}", args.input.display()))?;
    let mut restrictions = Vec::new();
    reader.for_each(|element| {
        let Element::Relation(relation) = element else {
            return;
        };
        let tags: Vec<_> = relation.tags().collect();
        if !tags
            .iter()
            .any(|&(key, value)| key == "type" && value == "restriction")
        {
            return;
        }
        if tags.iter().any(|&(key, value)| {
            key == "except" && value.split(';').any(|item| item.trim() == "bicycle")
        }) {
            return;
        }
        let value = tags
            .iter()
            .find(|&&(key, _)| key == "restriction:bicycle")
            .or_else(|| tags.iter().find(|&&(key, _)| key == "restriction"))
            .map(|&(_, value)| value);
        let Some(value) = value else { return };
        let mut from_way = None;
        let mut via_node = None;
        let mut to_way = None;
        for member in relation.members() {
            match (member.role().ok(), member.member_type) {
                (Some("from"), RelMemberType::Way) => from_way = Some(member.member_id),
                (Some("via"), RelMemberType::Node) => via_node = Some(member.member_id),
                (Some("to"), RelMemberType::Way) => to_way = Some(member.member_id),
                _ => {}
            }
        }
        if let (Some(from_way), Some(via_node), Some(to_way)) = (from_way, via_node, to_way) {
            restrictions.push(Restriction {
                from_way,
                via_node,
                to_way,
                only: value.starts_with("only_"),
            });
        }
    })?;
    serde_json::to_writer(BufWriter::new(File::create(&args.output)?), &restrictions)?;
    eprintln!("wrote {} node-via turn restrictions", restrictions.len());
    Ok(())
}
