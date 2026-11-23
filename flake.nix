{
  description = "Sealed: anonymous polls with a tamper-evident log. Reproducible toolchain.";

  # One pinned nixpkgs. Node, npm and the Playwright Chromium all come from this
  # revision, so `nix develop` gives every machine the same toolchain. The npm
  # dependency tree is pinned separately by package-lock.json.
  inputs.nixpkgs.url = "github:NixOS/nixpkgs/d5cc6833999746cffdfe0598f7bc801a57b887a9";

  outputs =
    { self, nixpkgs }:
    let
      systems = [
        "x86_64-linux"
        "aarch64-linux"
      ];
      forAll = f: nixpkgs.lib.genAttrs systems (system: f nixpkgs.legacyPackages.${system});
    in
    {
      devShells = forAll (pkgs: {
        default = pkgs.mkShell {
          packages = [
            pkgs.nodejs_22
            pkgs.git
            pkgs.jq
            pkgs.curl
            pkgs.sqlite
            pkgs.coreutils
            pkgs.gnugrep
            pkgs.gnused
            pkgs.findutils
          ];
          # @playwright/test in package.json MUST be exactly this version
          # (pkgs.playwright-driver.version, 1.64.1 at the pinned revision).
          PLAYWRIGHT_BROWSERS_PATH = "${pkgs.playwright-driver.browsers}";
          PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD = "1";
          PLAYWRIGHT_SKIP_VALIDATE_HOST_REQUIREMENTS = "true";
          SEALED_PLAYWRIGHT_VERSION = pkgs.playwright-driver.version;
        };
      });
    };
}
