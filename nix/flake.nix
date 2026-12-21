{
  description = "ranolp's macOS configuration";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixpkgs-unstable";

    nix-darwin = {
      url = "github:LnL7/nix-darwin/master";
      inputs.nixpkgs.follows = "nixpkgs";
    };

    home-manager = {
      url = "github:nix-community/home-manager/master";
      inputs.nixpkgs.follows = "nixpkgs";
    };

    homebrew-brew = {
      url = "github:Homebrew/brew";
      flake = false;
    };

    nix-homebrew = {
      url = "github:zhaofengli/nix-homebrew";
      inputs.brew-src.follows = "homebrew-brew";
    };

    # Whiteboard's Homebrew tap, pinned in flake.lock; moves with `nix flake update`.
    devdotfast-tap = {
      url = "github:devdotfast/homebrew-tap";
      flake = false;
    };

    nur.url = "github:nix-community/NUR";
  };

  outputs =
    {
      self,
      nixpkgs,
      nix-darwin,
      home-manager,
      nix-homebrew,
      nur,
      homebrew-brew,
      devdotfast-tap,
      ...
    }:
    let
      username = "ranolp";
    in
    {
      formatter.aarch64-darwin = nixpkgs.legacyPackages.aarch64-darwin.nixfmt-rfc-style;

      homeConfigurations."ranolp-archwsl" = home-manager.lib.homeManagerConfiguration {
        pkgs = import nixpkgs {
          system = "x86_64-linux";
          config.allowUnfree = true;
        };
        modules = [
          ./home
          ./home/linux
        ];
      };

      darwinConfigurations."ranolp-work-MBP-26" = nix-darwin.lib.darwinSystem {
        system = "aarch64-darwin";
        modules = [
          ./darwin
          nix-homebrew.darwinModules.nix-homebrew
          home-manager.darwinModules.home-manager
          {
            system.configurationRevision = self.rev or self.dirtyRev or null;

            nix-homebrew = {
              enable = true;
              enableRosetta = false;
              user = username;
              taps."devdotfast/homebrew-tap" = devdotfast-tap;
            };

            home-manager = {
              useGlobalPkgs = true;
              useUserPackages = true;
              backupFileExtension = "before-hm";
              users.${username} = {
                imports = [
                  ./home
                  ./home/darwin
                ];
              };
            };

            nixpkgs.overlays = [
              (final: prev: {
                nur = import nur {
                  pkgs = prev;
                  nurpkgs = prev;
                };

                mise = import ./home/darwin/packages/mise.nix { pkgs = prev; };
              })
            ];
          }
        ];
      };
    };
}
