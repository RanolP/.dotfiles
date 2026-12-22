{ pkgs, ... }:
let
  hostName = "ranolp-work-MBP-26";

  # Casks installed only on a specific machine. Git-managed, but scoped by
  # hostname so other Macs don't get them and re-imaging a host restores them.
  # Add a new hostname key when onboarding another Mac.
  casksByHost = {
    "ranolp-work-MBP-26" = [
      "displaylink" # external displays via USB-C dock
      "obs" # screen recording / streaming
      "steam" # games
      "tailscale-app" # tailnet VPN
    ];
  };

  # Spotlight privacy list (System Settings > Spotlight > Search Privacy), set
  # to exactly this list at activation. Directories that apps rewrite every few
  # minutes and nobody searches; hidden dot-dirs and ~/Library/Caches are
  # already skipped by Spotlight and need no entry.
  spotlightExclusions = map (p: "/Users/ranolp/Library/Application Support/${p}") [
    "Firefox"
    "t3code-v2"
    "Notion"
    "Figma"
    "Code"
    "Slack"
    "rhobot"
  ];
in
{
  # Touch ID for sudo
  security.pam.services.sudo_local.touchIdAuth = true;

  # The Touch ID button turns the display off without sleeping, so T3 Code
  # keeps taking remote requests while the screen is dark.
  power.sleep.allowSleepByPowerButton = false;

  # T3 Code opens its terminal with $SHELL (/bin/sh here) unless the server
  # process carries T3CODE_TERMINAL_SHELL. It reads that only from its own
  # launchd env (the `$SHELL -ilc` copy is an allowlist without it), so set it
  # for GUI apps. Takes effect on the next T3 Code launch. Project scripts
  # blank it on purpose and keep running in $SHELL.
  launchd.user.envVariables.T3CODE_TERMINAL_SHELL = "/etc/profiles/per-user/ranolp/bin/nu";
  # Whiteboard runs local-only: its desktop server reads this from the app's
  # launchd env and opts out of PostHog telemetry and crash-dump upload
  # whatever the in-app setting says. Shells get it from programs/telemetry.nix.
  launchd.user.envVariables.DEV_FAST_TELEMETRY_DISABLED = "1";

  nix-homebrew = {
    taps."ranolp/homebrew-pins" = builtins.path {
      path = ./homebrew-pins;
      name = "homebrew-pins";
    };
    trust.taps = [ "ranolp/pins" ];
    trust.casks = [ "devdotfast/tap/whiteboard" ];
  };

  # Homebrew — GUI apps only (CLI tools go through nix)
  homebrew = {
    enable = true;
    onActivation = {
      autoUpdate = false;
      # Casks move with the rebuild, not by hand: Karabiner 16.0.0's CGEventTap
      # leak stayed installed for months because the default is --no-upgrade.
      upgrade = true;
      cleanup = "zap";
      # Silently zap anything not declared above -- no interactive prompt.
      # Everything Homebrew-installed is declared here, so a leftover is always
      # undeclared drift (manual `brew install`, orphan dep, renamed cask).
      extraFlags = [ "--force" ];
    };
    # Self-updating casks (karabiner-elements, raycast, ...) are skipped by a
    # plain upgrade; greedy makes the rebuild the one place they move.
    greedyCasks = true;
    # A Brewfile entry carries no version, so a cask that must stay at an old
    # version comes from ./homebrew-pins, which holds that version's cask file
    # (thaw: 3.x needs macOS 27). Remove the file to follow upstream again.
    taps = [
      "ranolp/pins"
      "devdotfast/tap" # Whiteboard; the tap itself is pinned in flake.nix
    ];
    brews = [
      "cloudflared"
      "git-absorb"
      "git-filter-repo"
      "mdbook"
      "libmagic" # libmagic dylib for python-magic (reuse tool, via mise pipx)
    ];
    casks = [
      "cuadriver" # Cua Driver: background computer-use driver (MCP server in claude/mcp.json)
      "openusage"
      "raycast"
      "karabiner-elements"
      "linearmouse"
      "font-iosevka-nerd-font"
      "font-pretendard"
      "font-d2coding"
      "discord"
      "bitwarden"
      "figma"
      "slack"
      "android-commandlinetools"
      "temurin"
      "google-chrome"
      "firefox@developer-edition" # profile/addons still declared in nix/home/darwin/programs/firefox.nix
      "notion"
      "keybase"
      "shottr"
      "menubarx" # menu bar browser
      "proxyman" # HTTP debugging proxy
      "ranolp/pins/thaw" # menu bar utility, held at the version in ./homebrew-pins
      "t3-code" # GUI for coding agents (Claude Code, Codex)
      "devdotfast/tap/whiteboard" # whiteboard.build desktop app; self-updating, telemetry off via launchd env
    ]
    ++ (casksByHost.${hostName} or [ ]);
  };

  # macOS system defaults
  system.defaults = {
    dock = {
      autohide = true;
      show-recents = false;
      # hot corner: bottom-left → lock screen (modifier set via activation script)
      wvous-bl-corner = 13;
      persistent-apps = [ ];
    };
    finder = {
      AppleShowAllExtensions = true;
      AppleShowAllFiles = true;
      FXPreferredViewStyle = "clmv";
      ShowPathbar = true;
    };
    NSGlobalDomain = {
      AppleInterfaceStyle = "Dark";
      KeyRepeat = 2;
      InitialKeyRepeat = 15;
      ApplePressAndHoldEnabled = false; # key repeat instead of accent popup
      "com.apple.keyboard.fnState" = true; # F1~Fn 우선 사용
    };
    trackpad = {
      Clicking = true;
      TrackpadThreeFingerDrag = true;
    };
    NSGlobalDomain."com.apple.mouse.tapBehavior" = 1;
    controlcenter.Bluetooth = false;
    # Rex preferences chosen in its Settings window. Written at activation;
    # Rex can still change them until the next rebuild. Window frames,
    # activity history, sync servers and migration flags are app state and
    # stay out.
    CustomUserPreferences."com.superlogical.rex" = {
      # Settings > Shell ("Choose the command run when a new local terminal
      # opens"): new local panes start nushell directly instead of the
      # /bin/sh login shell.
      "Workspace.terminalStartupCommand" = "${pkgs.lib.getExe pkgs.nushell} --login";
      "Workspace.appearance" = "dark";
      "Workspace.darkThemeID" = "merino-dark";
      "Workspace.lightThemeID" = "merino-light";
      "Workspace.interfaceStyle" = "blendTheme";
      "Workspace.cursorShader" = "blazeTapered";
      "Workspace.cursorShadersEnabled" = false;
      "Workspace.activityGrouping" = "priority";
      "Workspace.inactivePaneFadeMode" = "none";
      "Workspace.usesStandardInactiveWindowPaneStyles" = true;
      "Workspace.paneDensity" = "comfortable";
      "Workspace.paneHeaderVisibility" = "always";
      "Workspace.showsPaneHeaders" = true;
      "Workspace.showsActivePaneBorder" = true;
      "Workspace.shellIconTheme" = "default";
      "Workspace.sidebarPosition" = "left";
      "Workspace.sidebarShowsActivity" = false;
      "Workspace.tabIconTintMode" = "off";
      "Workspace.tabStyle" = "vertical";
      "Workspace.launchKeyboardLayoutID" = "com.apple.keylayout.ABC";
      "Workspace.experiments.usesNewQuickSwitcher" = true;
      "Workspace.terminalFontName" = "Iosevka Nerd Font Mono";
      "Workspace.terminalFallbackFontNames" = [ "D2Coding" ];
      "Workspace.terminalFontPointSize" = 16.0;
      "Workspace.terminalFontSmoothing" = false;
      "Workspace.terminalCopyOnSelect" = true;
      "Workspace.terminalCursorStyle" = "bar";
      "Workspace.terminalCursorStyleForced" = false;
      "Workspace.terminalUseThemePalette" = false;
      "Workspace.terminalUsesDisplayP3" = true;
      "rex.agents.names-sessions" = true;
      "rex.developer-mode-enabled" = true;
      "rex.server.run-mode" = "bundled";
      "rex.server.automatic-restart-enabled" = true;
      "rex.server.block-plugin-reload-enabled" = false;
      "rex.server.web-client-origin-patterns" = [ "https://rex.superlogical.com" ];
    };
    # Cap Xcode / xcodebuild parallel compile tasks to the 4 P-cores on this
    # 24 GB Mac to avoid swap storms during iOS/macOS builds.
    CustomUserPreferences."com.apple.dt.Xcode".IDEBuildOperationMaxNumberOfConcurrentCompileTasks = 4;
  };

  # Extra tweaks not covered by nix-darwin options (runs as root, sudo -u for user prefs)
  system.activationScripts.extraActivation.text = ''
        # Chrome enterprise policy — declarative extension management
        mkdir -p /Library/Google/Chrome/policies/managed
        cat > /Library/Google/Chrome/policies/managed/extensions.json << 'CHROMEPOLICY'
    {"ExtensionInstallForcelist":["fcoeoabgfenejglbffodgkkbkcdhcgfn;https://clients2.google.com/service/update2/crx"]}
    CHROMEPOLICY
        chmod 644 /Library/Google/Chrome/policies/managed/extensions.json

        xcode=$(find /Applications -maxdepth 1 -name 'Xcode*.app' -type d 2>/dev/null | sort -V | tail -1)
        if [ -n "$xcode" ]; then xcode-select -s "$xcode/Contents/Developer"; fi
        sudo -u ranolp defaults write com.apple.dock wvous-bl-modifier -int 1048576
        sudo -u ranolp defaults write com.apple.Spotlight "NSStatusItem Visible Item-0" -bool false
        sudo -u ranolp defaults write com.apple.AppleMultitouchTrackpad TrackpadThreeFingerDrag -bool true
        sudo -u ranolp defaults write com.apple.driver.AppleBluetoothMultitouch.trackpad TrackpadThreeFingerDrag -bool true
        sudo -u ranolp defaults write com.apple.AppleMultitouchTrackpad Dragging -bool true
        sudo -u ranolp defaults write com.apple.driver.AppleBluetoothMultitouch.trackpad Dragging -bool true
        sudo -u ranolp defaults write com.apple.HIToolbox TISRomanSwitchState -int 0
        # Analytics: no diagnostics to Apple or app developers, no personalized ads
        defaults write "/Library/Application Support/CrashReporter/DiagnosticMessagesHistory.plist" AutoSubmit -bool false
        defaults write "/Library/Application Support/CrashReporter/DiagnosticMessagesHistory.plist" ThirdPartyDataSubmit -bool false
        sudo -u ranolp defaults write com.apple.AdLib allowApplePersonalizedAdvertising -bool false
        sudo -u ranolp defaults write cc.ffitch.shottr allowTelemetry -bool false
        sudo -u ranolp defaults write com.robinebers.openusage.telemetry enabled -bool false
        # Liquid Glass 비활성화 (SwiftUI layer, macOS 26 Tahoe)
        # FeatureFlags plist approach caused fully transparent UI on 26.4+; use per-user SwiftUI default instead
        sudo -u ranolp defaults write -g com.apple.SwiftUI.DisableSolarium -bool YES
        # Remove old FeatureFlags plists that caused transparent UI corruption
        rm -f /Library/Preferences/FeatureFlags/Domain/SwiftUI.plist
        rm -f /Library/Preferences/FeatureFlags/Domain/IconServices.plist

        # Symbolic hotkeys: F18 → 한영 (ID 60), Spotlight Cmd+Space 비활성화 (ID 64),
        # Screenshot toolbar Cmd+Shift+S (ID 184, replaces default Cmd+Shift+5)
        sudo -u ranolp python3 - <<'EOF'
    import plistlib
    path = '/Users/ranolp/Library/Preferences/com.apple.symbolichotkeys.plist'
    with open(path, 'rb') as f:
        p = plistlib.load(f)
    h = p.setdefault('AppleSymbolicHotKeys', {})
    h['60']  = {'enabled': True,  'value': {'parameters': [65535, 79, 0],       'type': 'standard'}}
    h['64']  = {'enabled': False, 'value': {'parameters': [65535, 49, 1048576], 'type': 'standard'}}
    h['184'] = {'enabled': True,  'value': {'parameters': [115, 1, 1179648],    'type': 'standard'}}
    with open(path, 'wb') as f:
        plistlib.dump(p, f)
    EOF
        /System/Library/PrivateFrameworks/SystemAdministration.framework/Resources/activateSettings -u

        # Spotlight privacy list: replace Exclusions with spotlightExclusions and
        # restart mds only when it changed; the previous list is printed so a
        # GUI-added entry is never dropped silently.
        python3 - '${builtins.toJSON spotlightExclusions}' <<'EOF'
    import json, plistlib, subprocess, sys
    path = '/System/Volumes/Data/.Spotlight-V100/VolumeConfiguration.plist'
    want = json.loads(sys.argv[1])
    try:
        with open(path, 'rb') as f:
            p = plistlib.load(f)
    except PermissionError:
        print('spotlight exclusions: skipped; grant Full Disk Access to the terminal running darwin-rebuild, then rebuild again')
        sys.exit(0)
    old = p.get('Exclusions', [])
    if old != want:
        print(f'spotlight exclusions: {old} -> {want}')
        p['Exclusions'] = want
        with open(path, 'wb') as f:
            plistlib.dump(p, f, fmt=plistlib.FMT_BINARY)
        subprocess.run(['launchctl', 'kickstart', '-k', 'system/com.apple.metadata.mds'], check=False)
    EOF
  '';

  # Nix settings
  nix.settings = {
    experimental-features = [
      "nix-command"
      "flakes"
    ];
  };

  # Primary user (required for homebrew, dock, finder, NSGlobalDomain options)
  system.primaryUser = "ranolp";

  networking.hostName = hostName;
  networking.localHostName = hostName;

  # User definition (needed for home-manager homeDirectory derivation)
  # Login shell is /bin/sh. Both nushell and zsh as the login shell hung Claude
  # Code's Bash tool at startup: nushell via heavy per-invocation startup, zsh via
  # a job-control deadlock (interactive zsh blocks in acquire_pgrp/tcsetpgrp when
  # spawned on a tty it isn't the foreground pgrp of). /bin/sh has a trivial,
  # non-blocking startup. Rex opens Nushell via its startup command (system.defaults).
  users.users.ranolp = {
    name = "ranolp";
    home = "/Users/ranolp";
    shell = "/bin/sh";
  };

  # Allow unfree packages
  nixpkgs.config.allowUnfree = true;

  nix.optimise.automatic = true;

  # Disable compinit + bashcompinit in /etc/zshrc — slow with nix store paths
  programs.zsh = {
    enable = true;
    enableCompletion = false;
    enableBashCompletion = false;
  };

  system.stateVersion = 6;
}
