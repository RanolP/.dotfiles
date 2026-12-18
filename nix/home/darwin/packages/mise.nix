{ pkgs }:

# The official release binary, not nixpkgs' build: nixpkgs builds mise with
# native-tls, which on macOS cannot speak TLS 1.3, and tuf-repo-cdn.sigstore.dev
# now refuses anything older -- every aqua attestation check and npm provenance
# check fails with "bad protocol version" (jdx/mise#16409, fixed in 2026.12.2).
pkgs.stdenv.mkDerivation rec {
  pname = "mise";
  version = "2026.12.11";

  src = pkgs.fetchurl {
    url = "https://github.com/jdx/mise/releases/download/v${version}/mise-v${version}-macos-arm64.tar.gz";
    hash = "sha256-s/x8PWOMV9v2iQCA+OE2mBjuo0h7+C0t9jJM3q2y1rI=";
  };

  sourceRoot = ".";

  installPhase = ''
    mkdir -p $out/bin
    install -m 755 mise/bin/mise $out/bin/mise
  '';

  meta = {
    description = "Polyglot tool version manager";
    homepage = "https://github.com/jdx/mise";
    platforms = [ "aarch64-darwin" ];
    mainProgram = "mise";
  };
}
