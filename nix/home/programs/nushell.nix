{ pkgs, lib, ... }:
{
  programs.nushell = {
    enable = true;
    # Every module hands nushell its variables through environmentVariables,
    # so sourcing hm-session-vars.sh as well would only duplicate them.
    loadSessionVariables = false;
    extraEnv =
      builtins.readFile ../configs/nushell/env.common.nu
      + lib.optionalString pkgs.stdenv.hostPlatform.isDarwin (
        builtins.readFile ../configs/nushell/env.darwin.nu
      )
      + lib.optionalString pkgs.stdenv.hostPlatform.isLinux (
        builtins.readFile ../configs/nushell/env.linux.nu
      );
    extraConfig = builtins.readFile ../configs/nushell/config.nu;
    shellAliases = import ./aliases.nix;
  };
}
