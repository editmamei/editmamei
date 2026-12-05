# Editmamei Desktop for Nix

A Nix package of Editmamei Desktop for Linux, x86-64 and ARM64. It installs the published `.deb` with its programs linked
against nixpkgs' libraries; `sources.json` names the version and the files' hashes.

## Install

With flakes, from a checkout of this repository:

```sh
nix profile install ./desktop/nix
```

On NixOS, in a flake-based configuration, add this folder as an input and its overlay:

```nix
nixpkgs.overlays = [ editmamei.overlays.default ];
nixpkgs.config.allowUnfreePredicate = p: lib.getName p == "editmamei-desktop";
environment.systemPackages = [ pkgs.editmamei-desktop pkgs.gimp ];
```

Editmamei Desktop is source-available, not free software, so nixpkgs builds it only once it is allowed. The flake's own
packages allow it already.

## GIMP

The app edits with GIMP 3. nixpkgs' `gimp` is GIMP 3, and the app finds it on `PATH`. The Flatpak (`org.gimp.GIMP`) works
too.

## Updates

Nix updates the app (`nix profile upgrade`, or a rebuild); the app's own update check says so instead of updating itself.

## A new version

`sources.json` names the version the package installs. After a version is published, point it there with the two
published `.deb` files:

```sh
node desktop/nix/bump-sources.mjs <version> Editmamei-Desktop_<version>_amd64.deb Editmamei-Desktop_<version>_arm64.deb
```

## Tests

CI builds the package from each run's `.deb` and runs `test.nix`, a NixOS VM test: the render helper with and without a
display, the engine editing a photo in GIMP, and the app's window (`.github/workflows/desktop-nix.yml`).
