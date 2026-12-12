{ pkgs }:

# The prebuilt Executor runtime the npm `executor` launcher would download on
# first run, fetched here instead so launchd gets a fixed store path. The hash is
# the launcher's own pin: `runtimes.darwin-arm64` in executor@<version>'s
# package.json. Bump `version` and `sha256` together, and with them the
# `apps` version in configs/executor/apps/*/package.json (`executor apps
# framework` prints it). Windows pins the same release as "http:executor" in
# xpkg/configs/mise/config.toml; bump that one too.
pkgs.stdenvNoCC.mkDerivation rec {
  pname = "executor";
  version = "2.0.0-beta.87";

  src = pkgs.fetchurl {
    url = "https://github.com/UsefulSoftwareCo/executor/releases/download/executor@${version}/executor-${version}-darwin-arm64.tgz";
    sha256 = "0a42e606a30dd0de6c558d10292302273b4c912dd97e48b9e4451c590ed6747e";
  };

  sourceRoot = "package";
  # The binary finds its runtime/ and apps/ next to itself, and its bundled
  # git and collector are signed Mach-O files: copy the tree as shipped.
  dontFixup = true;

  installPhase = ''
    mkdir -p $out/lib/executor $out/bin
    cp -R . $out/lib/executor/
    ln -s $out/lib/executor/executor $out/bin/executor
  '';

  meta = {
    description = "Executor: local MCP gateway that holds and refreshes upstream OAuth logins";
    homepage = "https://executor.sh";
    platforms = [ "aarch64-darwin" ];
  };
}
