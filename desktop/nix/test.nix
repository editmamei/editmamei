# NixOS VM test of a built package: the render helper with and without a display, the engine (run through the profile's
# link, as AI apps run it) editing a photo in GIMP 3, and the app opening its window.
{
  pkgs,
  package,
}:
let
  helper = "${package}/lib/Editmamei Desktop/editmamei-render";
  python = pkgs.python3.withPackages (ps: [ ps.pillow ]);
in
pkgs.testers.runNixOSTest {
  name = "editmamei-desktop";
  nodes.machine =
    { ... }:
    {
      imports = [
        (pkgs.path + "/nixos/tests/common/user-account.nix")
        (pkgs.path + "/nixos/tests/common/x11.nix")
      ];
      test-support.displayManager.auto.user = "alice";
      environment.systemPackages = [
        package
        pkgs.gimp
        pkgs.xorg.xauth
        python
      ];
      virtualisation.memorySize = 4096;
      virtualisation.cores = 2;
      virtualisation.diskSize = 8192;
    };
  testScript = ''
    machine.wait_for_x()
    machine.wait_for_file("/home/alice/.Xauthority")
    # The test driver looks for windows as root, with alice's X cookie.
    machine.succeed("xauth merge /home/alice/.Xauthority")
    # Headless: the helper starts its own Xvfb.
    machine.succeed("su - alice -c \"env -u DISPLAY ${python}/bin/python3 ${./test/helper.py} '${helper}' headless\" >&2")
    machine.succeed("su - alice -c \"DISPLAY=:0 ${python}/bin/python3 ${./test/helper.py} '${helper}' desktop\" >&2")
    machine.succeed("su - alice -c '${python}/bin/python3 ${./test/engine.py}' >&2")
    machine.execute("su - alice -c 'DISPLAY=:0 editmamei-desktop >/tmp/app.log 2>&1 &'")
    machine.wait_for_window("Editmamei")
    machine.sleep(10)
    machine.screenshot("app")
  '';
}
