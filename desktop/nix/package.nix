# Editmamei Desktop for Nix: the published .deb, its programs linked against nixpkgs' libraries. The .deb's layout is kept
# under $out (bin/, and lib/Editmamei Desktop/ for the engine, the render helper and the app's other files), because the
# app finds those files relative to its own path.
{
  lib,
  stdenv,
  fetchurl,
  dpkg,
  autoPatchelfHook,
  wrapGAppsHook3,
  makeWrapper,
  webkitgtk_4_1,
  gtk3,
  glib,
  glib-networking,
  libsoup_3,
  cairo,
  gdk-pixbuf,
  dbus,
  gst_all_1,
  bubblewrap,
  xdg-dbus-proxy,
  xdg-utils,
  xorg,
  # Built from a local .deb instead of the published one (CI builds the package it just made).
  debFile ? null,
  sources ? lib.importJSON ./sources.json,
  version ? sources.version,
}:

let
  arch =
    {
      x86_64-linux = "amd64";
      aarch64-linux = "arm64";
    }
    .${stdenv.hostPlatform.system}
      or (throw "Editmamei Desktop is built for x86_64-linux and aarch64-linux only");

  deb =
    if debFile != null then
      debFile
    else
      fetchurl {
        url = "https://downloads.editmamei.com/desktop/${version}/Editmamei-Desktop_${version}_${arch}.deb";
        hash = sources.hashes.${arch};
      };

  # The render helper's video and sound: H.264 (x264enc in -ugly) and AAC (avenc_aac in -libav).
  gstPlugins = [
    gst_all_1.gstreamer
    gst_all_1.gst-plugins-base
    gst_all_1.gst-plugins-good
    gst_all_1.gst-plugins-bad
    gst_all_1.gst-plugins-ugly
    gst_all_1.gst-libav
  ];

  # Programs the app and the render helper start by name: the WebKit sandbox, and Xvfb for headless rendering.
  runtimePath = lib.makeBinPath [
    bubblewrap
    xdg-dbus-proxy
    xdg-utils
    xorg.xorgserver
  ];

  appDir = "lib/Editmamei Desktop";
in
stdenv.mkDerivation {
  pname = "editmamei-desktop";
  inherit version;
  src = deb;

  nativeBuildInputs = [
    dpkg
    autoPatchelfHook
    wrapGAppsHook3
    makeWrapper
  ];

  buildInputs = [
    webkitgtk_4_1
    gtk3
    glib
    glib-networking
    libsoup_3
    cairo
    gdk-pixbuf
    dbus
    stdenv.cc.cc.lib
  ]
  ++ gstPlugins;

  unpackPhase = ''
    runHook preUnpack
    dpkg-deb -x "$src" .
    runHook postUnpack
  '';

  dontConfigure = true;
  dontBuild = true;
  # The bundled Node.js and the app's programs are kept byte for byte, apart from their library paths.
  dontStrip = true;
  # Wrapped by hand below: the render helper lives outside bin/.
  dontWrapGApps = true;

  installPhase = ''
    runHook preInstall
    mkdir -p "$out"
    cp -r usr/* "$out/"
    # The AppArmor profile is for Ubuntu's user-namespace rule; NixOS has no such rule.
    rm -rf "$out/share/editmamei-desktop"
    # The launcher AI apps run: a link to the one beside the engine, which finds the engine from its own real path.
    rm -f "$out/bin/editmamei-engine"
    ln -s "$out/${appDir}/editmamei-engine" "$out/bin/editmamei-engine"
    runHook postInstall
  '';

  postFixup = ''
    wrapProgram "$out/bin/editmamei-desktop" \
      "''${gappsWrapperArgs[@]}" \
      --prefix PATH : ${runtimePath}
    # The helper runs bwrap and Xvfb by absolute path only; under Nix these name the store's copies.
    wrapProgram "$out/${appDir}/editmamei-render" \
      "''${gappsWrapperArgs[@]}" \
      --prefix PATH : ${runtimePath} \
      --set EDITMAMEI_RENDER_BWRAP ${bubblewrap}/bin/bwrap \
      --set EDITMAMEI_RENDER_XVFB ${xorg.xorgserver}/bin/Xvfb
  '';

  meta = {
    description = "Edit photos in GIMP with AI";
    homepage = "https://editmamei.com";
    # Source-available, not free software: nixpkgs builds it only once unfree packages are allowed for it.
    license =
      lib.licenses.fsl11Mit or {
        shortName = "fsl11Mit";
        spdxId = "FSL-1.1-MIT";
        fullName = "Functional Source License, Version 1.1, MIT Future License";
        url = "https://fsl.software/FSL-1.1-MIT.template.md";
        free = false;
        redistributable = true;
      };
    sourceProvenance = [ lib.sourceTypes.binaryNativeCode ];
    platforms = [
      "x86_64-linux"
      "aarch64-linux"
    ];
    mainProgram = "editmamei-desktop";
  };
}
