{
  description = "Editmamei Desktop: edit photos in GIMP with AI";

  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";

  outputs =
    { self, nixpkgs }:
    let
      lib = nixpkgs.lib;
      systems = [
        "x86_64-linux"
        "aarch64-linux"
      ];
      # Editmamei Desktop is source-available, not free software, so it is allowed here by name.
      pkgsFor =
        system:
        import nixpkgs {
          inherit system;
          config.allowUnfreePredicate = p: lib.getName p == "editmamei-desktop";
        };
      forAll = f: lib.genAttrs systems (system: f (pkgsFor system));
    in
    {
      packages = forAll (pkgs: rec {
        editmamei-desktop = pkgs.callPackage ./package.nix { };
        default = editmamei-desktop;
      });

      # For a NixOS configuration; that configuration must allow the package (allowUnfree or allowUnfreePredicate).
      overlays.default = final: _: { editmamei-desktop = final.callPackage ./package.nix { }; };

      # For CI: the package from a local .deb, and the NixOS VM test of a package.
      fromDeb = forAll (
        pkgs: deb: version:
        pkgs.callPackage ./package.nix {
          debFile = deb;
          inherit version;
        }
      );
      vmTest = forAll (pkgs: package: pkgs.callPackage ./test.nix { inherit package; });
    };
}
