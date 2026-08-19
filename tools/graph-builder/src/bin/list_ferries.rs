use anyhow::Result;
use clap::Parser;
use osmpbf::{Element, ElementReader};
use std::path::PathBuf;

#[derive(Parser)]
struct Args {
    #[arg(long)]
    input: PathBuf,
    #[arg(long)]
    contains: Option<String>,
}

fn main() -> Result<()> {
    let args = Args::parse();
    ElementReader::from_path(args.input)?.for_each(|element| {
        let Element::Way(way) = element else { return };
        let tags: Vec<_> = way.tags().collect();
        if !tags
            .iter()
            .any(|&(key, value)| key == "route" && value == "ferry")
        {
            return;
        }
        let name = tags
            .iter()
            .find(|&&(key, _)| key == "name")
            .map(|&(_, value)| value)
            .unwrap_or("");
        if args
            .contains
            .as_ref()
            .is_some_and(|needle| !name.contains(needle))
        {
            return;
        }
        let status = tags
            .iter()
            .find(|&&(key, _)| {
                matches!(
                    key,
                    "disused" | "abandoned" | "operational_status" | "end_date"
                )
            })
            .map(|&(key, value)| format!("{key}={value}"))
            .unwrap_or_default();
        println!("{}\t{}\t{}", way.id(), name, status);
    })?;
    Ok(())
}
