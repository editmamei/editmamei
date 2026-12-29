//! Where the photo folder is not there yet: every other system than Windows, and every version without the feature.

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use tauri::AppHandle;

pub use super::at_login::PHOTOS_FLAG as BACKGROUND;

const NO: &str = "The photo folder is not in this version.";

#[derive(Serialize, Clone)]
pub struct Shown;

#[derive(Serialize, Deserialize, Clone, Copy)]
pub struct Question {}

#[derive(Deserialize, Clone, Copy)]
#[serde(rename_all = "snake_case")]
pub enum Merge {
    Add,
    Inside,
    No,
}

pub fn shown(_: &AppHandle) -> Option<Shown> {
    None
}

pub fn origin(_: &AppHandle, _: &Path) -> Option<String> {
    None
}

pub fn place(_: &AppHandle, _: &str) -> Option<(PathBuf, Option<String>)> {
    None
}

pub fn signing_in(_: &AppHandle, _: bool) {}

pub fn overlaps(_: &AppHandle, _: &Path) -> bool {
    false
}

/// Whether this build has a photo folder at all.
#[cfg(feature = "remote")]
pub const HERE: bool = false;

#[cfg(feature = "remote")]
pub fn on_now(_: &AppHandle) -> (bool, bool) {
    (false, false)
}

pub fn is_on(_: &AppHandle) -> bool {
    false
}

pub fn stop(_: &AppHandle) -> bool {
    true
}

pub fn resume(_: &AppHandle) {}

pub fn turn_on(_: &AppHandle, _: Option<u32>) -> Result<(), String> {
    Err(NO.into())
}

pub fn merge(_: &AppHandle, _: Merge, _: u32) -> Result<(), String> {
    Err(NO.into())
}

pub fn turn_off(_: &AppHandle) -> Result<(), String> {
    Ok(())
}

pub fn choose(_: &AppHandle, _: &Path) -> Result<(), String> {
    Err(NO.into())
}

pub fn answer(_: &AppHandle, _: bool, _: Question) {}

pub fn again(_: &AppHandle) {}

pub fn anew(_: &AppHandle) {}

pub fn show_in_explorer(_: &AppHandle) -> Result<(), String> {
    Err(NO.into())
}

pub fn starts_at_login(_: &AppHandle) -> bool {
    false
}

pub fn set_at_login(_: &AppHandle, _: bool) -> Result<(), String> {
    Err(NO.into())
}

pub fn on_uninstall() {}

pub fn bring(_: &Path) -> bool {
    true
}
