use std::path::PathBuf;

/// Locate the `bb` binary: checks PATH first, then `~/.bb/bb`.
pub fn find_bb_binary() -> Option<PathBuf> {
    let output = std::process::Command::new("which")
        .arg("bb")
        .output()
        .ok()?;
    if output.status.success() {
        let s = String::from_utf8_lossy(&output.stdout).trim().to_string();
        if !s.is_empty() {
            return Some(PathBuf::from(s));
        }
    }
    let home = std::env::var_os("HOME")?;
    let candidate = PathBuf::from(home).join(".bb").join("bb");
    candidate.exists().then_some(candidate)
}
