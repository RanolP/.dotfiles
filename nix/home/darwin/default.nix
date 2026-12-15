{
  pkgs,
  lib,
  config,
  ...
}:
let
  typsi = pkgs.fetchFromGitHub {
    owner = "RanolP";
    repo = "typsi";
    rev = "b871faf98997bd0f49ef6170297ea0f34ea765d3";
    hash = "sha256-Ui8y3oo/rMEW8eWGzG+ecJSdmfDk9ipQ6qwGFkVY5qo=";
  };
  # Cap parallel native build workers and compiler memory on this 24 GB /
  # 10-core (4P + 6E) Mac so Go/Rust/Android/Xcode builds do not trigger a swap
  # storm while browsers, Electron apps, and AI sessions stay open. Mirrored
  # into zsh (sessionVariables -> .zshenv), nushell, and /bin/sh (.profile),
  # matching programs/telemetry.nix.
  buildThrottleVars = {
    GOFLAGS = "-p=4";
    GOMEMLIMIT = "4GiB";
    CARGO_BUILD_JOBS = "4";
    CARGO_PROFILE_DEV_DEBUG = "line-tables-only";
    MAKEFLAGS = "-j4";
    PYTORCH_MPS_HIGH_WATERMARK_RATIO = "0.6";
    PYTORCH_MPS_LOW_WATERMARK_RATIO = "0.4";
  };

  # Android CLI pre-release flags. ANDROID_CLI_APKSIM=1 unlocks the hidden
  # `android apksim` (droidsim), which runs a compiled APK as a Mac window with
  # no emulator. Drop it once apksim ships ungated.
  # https://x.com/evowizz/status/2131792947142090960
  androidCliVars = {
    ANDROID_CLI_APKSIM = "1";
  };
  shellEnvVars = buildThrottleVars // androidCliVars;

  # Absolute path: sudo resets PATH, so bare `darwin-rebuild` isn't found.
  rebuildCmd = "sudo /run/current-system/sw/bin/darwin-rebuild switch --flake /Users/ranolp/.dotfiles/nix#ranolp-work-MBP-26";

  # espanso ships its macOS build as an APFS .dmg nested inside a release .zip.
  # nixpkgs only source-builds it on darwin (GOLDEN RULE: never compile), the
  # Homebrew cask's nested-dmg unpack is broken under nix-homebrew (Homebrew
  # 5.1.7), and unpacking the app with 7zz breaks its code signature ("Espanso
  # is damaged"). So: fetch the release, keep the *intact* nested dmg here (pure
  # download, no build), then mount + ditto the notarized app into place at
  # activation (see home.activation.espanso below) -- exactly what the cask
  # does, preserving the developer signature. Bump `version`/`hash` together.
  # One Executor server holds and refreshes every upstream MCP OAuth login, so
  # parallel Claude sessions stop racing one shared keychain token (rotating
  # refresh tokens revoke the grant when two sessions refresh at once).
  # The binary is the mise pin "http:executor" in ../mise-global.toml, reached
  # through its shim so the launchd paths stay fixed across version bumps.
  executor = "${config.home.homeDirectory}/.local/share/mise/shims/executor";
  executorState = "${config.home.homeDirectory}/.local/state/executor";

  espansoApp = "${config.home.homeDirectory}/Applications/Espanso.app";
  espansoDmg = pkgs.stdenvNoCC.mkDerivation {
    pname = "espanso-dmg";
    version = "2.3.0";
    src = pkgs.fetchurl {
      url = "https://github.com/espanso/espanso/releases/download/v2.3.0/Espanso-Mac-Universal.zip";
      hash = "sha256-54VUO8N+mGBDTi4AzMGKXfdAmrmyDR9Bv8SAG15UPq4=";
    };
    nativeBuildInputs = [ pkgs.unzip ];
    dontConfigure = true;
    dontBuild = true;
    unpackPhase = ''unzip -q "$src"'';
    installPhase = ''install -Dm444 espanso/Espanso.dmg "$out/Espanso.dmg"'';
  };

  # ego lite (Chromium-based agent browser) ships a plain notarized .dmg from a
  # *moving* URL: the file behind it changes with each release. When the build
  # fails with a hash mismatch, take the "got:" hash and put it below. The app
  # self-updates, so activation copies it only when this store path changes
  # (stamp file), never on every rebuild.
  egoLiteApp = "${config.home.homeDirectory}/Applications/ego lite.app";
  egoLiteDmg = pkgs.fetchurl {
    url = "https://cdn.ego.app/setup/macos/arm64/egolite-Y7MbxKIuhzFB.dmg";
    hash = "sha256-ljFJBVVclmwb8j2iYEmYtA4fCjnqvxL93oEJ3B/Dwr8=";
  };
  # Mounts `dmg`, copies `bundle` out of it to `app` with ditto (keeps the
  # signature), and records the dmg path in `stampName`, so a rebuild re-copies
  # only when the source dmg changed or the app is missing.
  installDmgApp =
    {
      dmg,
      bundle,
      app,
      stampName,
    }:
    ''
      dmg="${dmg}"
      stamp="${config.home.homeDirectory}/Applications/${stampName}"
      if [ ! -d "${app}" ] || [ "$(cat "$stamp" 2>/dev/null)" != "$dmg" ]; then
        $DRY_RUN_CMD mkdir -p "${config.home.homeDirectory}/Applications"
        mnt="$($DRY_RUN_CMD mktemp -d)"
        $DRY_RUN_CMD /usr/bin/hdiutil attach "$dmg" -nobrowse -readonly -mountpoint "$mnt"
        $DRY_RUN_CMD rm -rf "${app}"
        $DRY_RUN_CMD /usr/bin/ditto "$mnt/${bundle}" "${app}"
        $DRY_RUN_CMD /usr/bin/hdiutil detach "$mnt"
        $DRY_RUN_CMD sh -c "printf '%s' '$dmg' > '$stamp'"
      fi
    '';
in
{
  imports = [
    ./programs/firefox.nix
    ./programs/vscode.nix
    ./programs/zsh.nix
  ];

  home.homeDirectory = "/Users/ranolp";

  home.sessionVariables = shellEnvVars;
  programs.nushell.environmentVariables = shellEnvVars;
  home.file.".profile".text = lib.mkBefore (
    lib.concatLines (lib.mapAttrsToList (k: v: "export ${k}=${lib.escapeShellArg v}") shellEnvVars)
  );

  # Global Gradle defaults for this 24 GB Mac: cap parallel workers to P-core
  # count, stop idle daemons after 5 min so finished builds return RAM, and
  # bound both the Gradle daemon and Kotlin compiler daemon heaps.
  home.file.".gradle/gradle.properties".text = ''
    org.gradle.workers.max=4
    org.gradle.daemon.idletimeout=300000
    org.gradle.jvmargs=-Xmx3g -XX:MaxMetaspaceSize=768m
    kotlin.daemon.jvm.options=-Xmx2g
  '';

  home.packages = with pkgs; [
    pinentry_mac
    pinentry-tty

    (import ./packages/xcodes.nix { inherit pkgs; })

    docker-compose

    # headless decompiler for reverse-engineering Apple frameworks (analyzeHeadless)
    ghidra

    # required by cocoapods
    gmp
    libyaml
  ];

  home.file.".docker/cli-plugins/docker-compose".source = "${pkgs.docker-compose}/bin/docker-compose";

  home.file.".config/karabiner/karabiner.json" = {
    force = true;
    source = ./configs/karabiner/karabiner.json;
  };

  home.file.".config/linearmouse/linearmouse.json".source = ./configs/linearmouse/linearmouse.json;

  # `ntn` is the official Notion CLI name, and every agent reaching for it
  # types `notion` instead. This shim keeps the wrong name working on PATH for
  # every shell, hook and subprocess -- a zsh alias would cover only
  # interactive zsh -- and names `ntn` on stderr at each call, so a model
  # reading the output learns the official name instead of relying on the door.
  home.file.".local/bin/notion" = {
    executable = true;
    text = ''
      #!/bin/sh
      echo "notion: the official command is 'ntn' -- this is a local shim. Use 'ntn' next time." >&2
      exec "$HOME/.local/share/mise/shims/ntn" "$@"
    '';
  };

  home.file.".gnupg/gpg-agent.conf".onChange = "${pkgs.gnupg}/bin/gpgconf --kill gpg-agent";

  # Claude Code's Bash tool probes $SHELL/PATH for a zsh and picks the
  # nix-built one, which (when spawned as a session leader with piped stdio,
  # exactly how Claude Code spawns it) loses SIGCHLD during $(...) command
  # substitution and blocks forever in sigsuspend -- ~50% repro. Apple's
  # /bin/zsh is immune, reads the same ~/.zshenv//.zprofile, so force it via
  # $SHELL, which short-circuits Claude Code's shell probing. ~/.local/bin
  # precedes mise's claude on PATH, so this wrapper wins.
  # The wrapper also wires named auth profiles (~/.claude-<profile>) by
  # sourcing configs/claude/profile-wiring.sh, shared with the Linux shim.
  home.file.".local/bin/claude" = {
    executable = true;
    text = ''
      #!/bin/sh
      # Every claude in this house is the aqua build pinned in mise-global.toml,
      # so the built-in autoupdater has nothing to do: left on, it npm-installs a
      # global copy into node/<ver>/bin every 30 minutes, which mise's PATH order
      # places AHEAD of mise/shims. Exported (not just set) so `claude -p` children
      # inherit it even when they run with --setting-sources "".
      export DISABLE_AUTOUPDATER=1
      . ${./../configs/claude/profile-wiring.sh}
      # MCP servers otherwise live only in the mutable per-profile
      # ~/.claude.json, so declare the shared ones here instead. --mcp-config
      # is variadic: it must come LAST or it swallows the prompt as extra
      # config paths, and the subcommands below reject it outright.
      #
      # Treat each server's type/url/headers in mcp.json as frozen once it is
      # authenticated: the stored OAuth token is keyed by
      # `<name>|sha256({type,url,headers}).slice(0,16)`, so editing any of the
      # three orphans the token and forces a fresh browser login. The store
      # path of mcp.json is NOT part of the key, so a plain rebuild keeps the
      # login. Tokens also live per profile, in the macOS keychain item
      # `Claude Code-credentials-<sha256($CLAUDE_CONFIG_DIR).slice(0,8)>`, so
      # each ~/.claude-* profile authenticates once on its own.
      case "$1" in
        agents|auth|auto-mode|config|doctor|gateway|install|mcp|migrate-installer|plugin|plugins|project|setup-token|ultrareview|update|upgrade)
          SHELL=/bin/zsh exec "$HOME/.local/share/mise/shims/claude" "$@"
          ;;
      esac
      # mcp.json lands in the world-readable nix store and in this public git
      # repo, so a server whose url, name or bearer token is employer-internal
      # lives in the untracked chmod-600 overlay below instead. --mcp-config is
      # variadic, so appending the overlay merges its servers in; absent file =
      # the public set alone, which every other server is fine with.
      PRIVATE_MCP="$HOME/.claude-personal/mcp.private.json"
      set -- "$@" --mcp-config ${./../configs/claude/mcp.json}
      if [ -r "$PRIVATE_MCP" ]; then
        set -- "$@" "$PRIVATE_MCP"
      fi
      SHELL=/bin/zsh exec "$HOME/.local/share/mise/shims/claude" "$@"
    '';
  };

  # The `executor` entry in configs/claude/mcp.json names this path as its
  # headersHelper (absolute: Claude Code runs it without a shell expansion
  # guarantee).
  home.file.".local/libexec/executor-mcp-headers" = {
    source = ../configs/executor/mcp-headers.sh;
    executable = true;
  };

  # The stdio command Codex, opencode and pi name for their `executor` MCP
  # server (configs/codex/config.toml, opencode/opencode.jsonc, pi/mcp.json).
  home.file.".local/libexec/executor-mcp-stdio" = {
    source = ../configs/executor/mcp-stdio.sh;
    executable = true;
  };

  # The local Executor server (http://127.0.0.1:4312, data in
  # ~/.executor/v2/cli). `serve --service` registers in server.json, which every
  # `executor` CLI call and the headersHelper read, so they attach to this
  # process instead of starting their own. If a server already holds the data
  # directory it exits 0, and SuccessfulExit=false then leaves that one be.
  # The shim path does not change on a version bump, so a running server keeps
  # the old version until it exits or the user logs out.
  launchd.agents.executor = {
    enable = true;
    config = {
      ProgramArguments = [
        "${executor}"
        "serve"
        "--service"
      ];
      RunAtLoad = true;
      KeepAlive = {
        SuccessfulExit = false;
      };
      ThrottleInterval = 10;
      EnvironmentVariables = {
        HOME = config.home.homeDirectory;
        USER = config.home.username;
        LOGNAME = config.home.username;
      };
      StandardOutPath = "${executorState}/launchd.out.log";
      StandardErrorPath = "${executorState}/launchd.err.log";
    };
  };

  # Makes the server's apps match configs/executor/apps.json plus the private
  # ~/.claude-personal/executor-apps.json (employer-internal servers). The
  # declaration's store path is in this plist, so a rebuild that changes it
  # reloads the agent and RunAtLoad applies it; it also runs once per login.
  # Idempotent: present apps are skipped, a source app redeploys only when its
  # files changed. Status and response bodies go to apply.log.
  launchd.agents.executor-apply = {
    enable = true;
    config = {
      ProgramArguments = [
        "${pkgs.python3}/bin/python3"
        "${../configs/executor/apply.py}"
        "${executor}"
        "${../configs/executor}/apps.json"
        "${config.home.homeDirectory}/.claude-personal/executor-apps.json"
      ];
      RunAtLoad = true;
      EnvironmentVariables = {
        HOME = config.home.homeDirectory;
        USER = config.home.username;
        LOGNAME = config.home.username;
      };
      StandardOutPath = "${executorState}/apply.log";
      StandardErrorPath = "${executorState}/apply.log";
    };
  };

  services.syncthing.enable = true;

  services.espanso = {
    enable = true;
    # The real binary is the notarized app ditto'd into ~/Applications at
    # activation (below). This stub just points the HM module + PATH at it;
    # it's pure symlinks (instant, no build). `version` satisfies the module.
    package = pkgs.runCommand "espanso-2.3.0" { version = "2.3.0"; } ''
      mkdir -p "$out/bin" "$out/Applications"
      ln -s "${espansoApp}" "$out/Applications/Espanso.app"
      ln -s "${espansoApp}/Contents/MacOS/espanso" "$out/bin/espanso"
    '';
    matches = {
      default.matches = [ ];
    };
  };

  # Install the notarized app from the intact dmg, preserving its signature
  # (7zz/unzip extraction corrupts the seal; hdiutil+ditto does not). Idempotent:
  # only re-mounts when the source dmg store path changes.
  #
  # Preserving the seal is also what keeps the Accessibility grant across bumps:
  # TCC pins a grant made to a broken-signature app to that build's cdhash, so
  # every reinstall silently voids it (the toggle still reads on). Granted to a
  # validly signed app, the requirement is identifier + team 6424323YUH, which
  # any later release satisfies. If a bump ever loses the permission again,
  # `sudo tccutil reset Accessibility com.federicoterzi.espanso` and re-grant --
  # never re-grant while a signature-broken copy is the one installed.
  home.activation.espanso = lib.hm.dag.entryAfter [ "writeBoundary" ] (installDmgApp {
    dmg = "${espansoDmg}/Espanso.dmg";
    bundle = "Espanso.app";
    app = espansoApp;
    stampName = ".espanso-dmg-source";
  });

  # Copies ego lite only when the fetched dmg changed, so a self-updated app
  # survives rebuilds.
  home.activation.egoLite = lib.hm.dag.entryAfter [ "writeBoundary" ] (installDmgApp {
    dmg = egoLiteDmg;
    bundle = "ego lite.app";
    app = egoLiteApp;
    stampName = ".ego-lite-dmg-source";
  });

  # Use `daemon` instead of `launcher` so espanso doesn't self-register a second plist
  launchd.agents.espanso.config.ProgramArguments = lib.mkForce [
    "${espansoApp}/Contents/MacOS/espanso"
    "daemon"
  ];

  xdg.configFile."espanso/match/packages/typsi".source = "${typsi}/packages/typsi";
  xdg.configFile."espanso/match/packages/nannosym".source = "${typsi}/packages/nannosym";

  # Dependabot-style weekly mise pin bumper. Fires daily at 10:30; a 7-day guard
  # inside the script gates real work to weekly (survives sleep/missed runs). No
  # RunAtLoad so it doesn't fire on every rebuild/login.
  launchd.agents.mise-bump = {
    enable = true;
    config = {
      ProgramArguments = [
        "${pkgs.python3}/bin/python3"
        "${../configs/mise/bump.py}"
      ];
      StartCalendarInterval = [
        {
          Hour = 10;
          Minute = 30;
        }
      ];
      EnvironmentVariables = {
        PATH = "${pkgs.mise}/bin:${pkgs.git}/bin:/usr/bin:/bin";
        HOME = config.home.homeDirectory;
      };
      StandardOutPath = "${config.home.homeDirectory}/.local/state/mise-bump/launchd.out.log";
      StandardErrorPath = "${config.home.homeDirectory}/.local/state/mise-bump/launchd.err.log";
    };
  };

  # Daily harness-quality stats: one line per finished KST day in
  # ~/.local/state/harness-stats/daily.jsonl, with catch-up after sleep. The
  # classifier calls need USER/LOGNAME (keychain login lookup) and
  # CLAUDE_CONFIG_DIR; PATH reaches the claude mise shim. No RunAtLoad.
  launchd.agents.harness-stats = {
    enable = true;
    config = {
      ProgramArguments = [
        "${pkgs.python3}/bin/python3"
        "${../configs/claude/harness-stats.py}"
      ];
      StartCalendarInterval = [
        {
          Hour = 4;
          Minute = 30;
        }
      ];
      EnvironmentVariables = {
        PATH = "${config.home.homeDirectory}/.local/share/mise/shims:${pkgs.git}/bin:/usr/bin:/bin";
        HOME = config.home.homeDirectory;
        USER = config.home.username;
        LOGNAME = config.home.username;
        CLAUDE_CONFIG_DIR = "${config.home.homeDirectory}/.claude-personal";
      };
      StandardOutPath = "${config.home.homeDirectory}/.local/state/harness-stats/launchd.out.log";
      StandardErrorPath = "${config.home.homeDirectory}/.local/state/harness-stats/launchd.err.log";
    };
  };

  # rhobot (~/syncthing/Projects/rhobot) runs all the time for dogfooding.
  # Secrets come from the login keychain, so a missing one fails the start
  # with a hint: run `pnpm start` once in a terminal to store it. The mise
  # shim picks node from the repo's mise.toml. launchd runs the supervisor,
  # which runs rhobot from a gated release worktree and switches versions on
  # `pnpm deploy-self` (blue-green, rollback on failure). Restarted 30s after
  # a crash.
  launchd.agents.rhobot = {
    enable = true;
    config = {
      ProgramArguments = [
        "${config.home.homeDirectory}/.local/share/mise/shims/node"
        "src/supervisor/main.ts"
      ];
      WorkingDirectory = "${config.home.homeDirectory}/syncthing/Projects/rhobot";
      RunAtLoad = true;
      KeepAlive = {
        SuccessfulExit = false;
      };
      ThrottleInterval = 30;
      EnvironmentVariables = {
        PATH = "${config.home.homeDirectory}/.local/share/mise/shims:${pkgs.git}/bin:/usr/bin:/bin";
        HOME = config.home.homeDirectory;
        USER = config.home.username;
        LOGNAME = config.home.username;
      };
      StandardOutPath = "${config.home.homeDirectory}/.local/state/rhobot/launchd.out.log";
      StandardErrorPath = "${config.home.homeDirectory}/.local/state/rhobot/launchd.err.log";
    };
  };

  programs.nushell.shellAliases = {
    rebuild = rebuildCmd;
  };

  programs.zsh.shellAliases = {
    rebuild = rebuildCmd;
  };

  home.activation.androidSdk = lib.hm.dag.entryAfter [ "writeBoundary" ] ''
    (
      export PATH="/usr/bin:/bin:$PATH"
      export ANDROID_HOME="$HOME/Library/Android/sdk"
      # The cask's `android` launches Android CLI, which accepts the SDK licenses itself
      android=/opt/homebrew/bin/android
      if [ -x "$android" ]; then
        "$android" --no-metrics --sdk="$ANDROID_HOME" sdk install \
          "platform-tools" \
          "platforms/android-35" \
          "build-tools/35.0.0" \
          "emulator" \
          "system-images/android-36/google_apis_playstore/arm64-v8a"
        # medium_phone resolves to the Play Store image above; create it only once so a rebuild keeps its data
        "$android" --no-metrics --sdk="$ANDROID_HOME" emulator list | grep -qx medium_phone \
          || "$android" --no-metrics --sdk="$ANDROID_HOME" emulator create medium_phone
      fi
    )
  '';
}
