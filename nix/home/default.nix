{
  pkgs,
  lib,
  config,
  ...
}:
let
  # Copy local.nix.example → local.nix and fill in secrets (gpg signing key, etc.)
  # local.nix is gitignored.
  hasLocal = builtins.pathExists ./local.nix;
  local = if hasLocal then import ./local.nix else { };

  anthropicsSkills = pkgs.fetchFromGitHub {
    owner = "anthropics";
    repo = "skills";
    rev = "57546260929473d4e0d1c1bb75297be2fdfa1949";
    hash = "sha256-1D9otXxDvmKASBu/vtAEWv6kE+U+jG4OxZpRLZbGEF0=";
  };

  # ego lite's browser-control skill, from the immutable v2.2.1 release asset
  # (the zip also holds index.js and a flat ego-browser/ dir, so no single root
  # to strip). Bump the version in the URL and the hash together.
  egoBrowserRelease = pkgs.fetchzip {
    url = "https://github.com/citrolabs/ego-lite/releases/download/v2.2.1/ego-browser-v2.2.1.zip";
    hash = "sha256-4nKiPuqJbGcQwGie2jxNkZ1M5bvcOPe+akUk4WCAsMc=";
    stripRoot = false;
  };

  # The CLI is the mise-pinned `npm:modern-web-guidance`; upstream SKILL.md runs
  # it through `npx ... @latest`, so rewrite those calls to the pinned binary.
  # The greps fail the build if an upstream rewording slips past the sed.
  modernWebGuidance = pkgs.fetchFromGitHub {
    owner = "GoogleChrome";
    repo = "modern-web-guidance";
    rev = "v0.0.196";
    hash = "sha256-9m+BsqvNv0InwgxdaJVQxMYb2JnUN3Q/8VsH+QPk8tg=";
  };
  modernWebGuidanceSkill = pkgs.runCommand "modern-web-guidance-skill" { } ''
    cp -r ${modernWebGuidance}/skills/modern-web-guidance $out
    chmod -R u+w $out
    sed -i \
      -e 's|npx -y modern-web-guidance@latest |modern-web-guidance |g' \
      -e 's| directly with `npx` using| using|' \
      -e '/^## Using npx/,/^- If the command hangs/c\
    ## Using the CLI\
    \
    - `modern-web-guidance` is a pinned binary on PATH (mise); run it directly by that name.' \
      $out/SKILL.md
    if grep -nE 'npx|pnpx|@latest' $out/SKILL.md; then echo "modern-web-guidance: unpatched launcher left in SKILL.md" >&2; exit 1; fi
    grep -q '^modern-web-guidance search ' $out/SKILL.md
    grep -q '^modern-web-guidance retrieve ' $out/SKILL.md
  '';
  # The vendored choco-pi tree, deployed to ~/.pi/agent/vendor/choco-pi where
  # configs/pi/settings.json points its relative `packages` entries (the review
  # extension writes its data under ~/.pi/agent/choco-pi, so the tree stays out
  # of that path). Pi never npm-installs a local package, so the two dirs with
  # third-party dependencies get node_modules from their committed pnpm
  # lockfiles -- the macOS twin of xpkg/configs/pi/install.nu. fetchPnpmDeps
  # only downloads registry tarballs and the install runs offline with
  # --ignore-scripts, so nothing compiles. Each lockfile has its own
  # fixed-output hash: after a lockfile change, set it to lib.fakeHash, build,
  # and copy the `got: sha256-...` value back.
  piVendor =
    let
      src = ./configs/pi/choco-pi;
      pnpm = pkgs.pnpm_11;
      nodeModules =
        name: dir: hash:
        pkgs.stdenvNoCC.mkDerivation (finalAttrs: {
          pname = "choco-pi-${name}-node-modules";
          version = "0";
          src = dir;
          pnpmDeps = pkgs.fetchPnpmDeps {
            inherit (finalAttrs) pname version src;
            inherit pnpm hash;
            fetcherVersion = 4;
          };
          nativeBuildInputs = [
            pnpm
            pkgs.pnpmConfigHook
          ];
          dontBuild = true;
          installPhase = ''
            runHook preInstall
            if [ ! -d node_modules ]; then
              echo "piVendor: pnpm install in ${name} left no node_modules" >&2
              exit 1
            fi
            cp -R node_modules $out
            runHook postInstall
          '';
        });
      webAccessModules =
        nodeModules "web-access" ./configs/pi/choco-pi/packages/choco-pi-web-access
          "sha256-Mc/ZxWUKA5MljxxzoPEZfty7JgyMEJB4wYNgzcWW6ew=";
      extensionsModules =
        nodeModules "extensions" ./configs/pi/choco-pi/extensions
          "sha256-z2Uea2EpZNimbzxVhEmQUeYo/3eYaTrN/6rLCzLI9XI=";
    in
    pkgs.runCommand "choco-pi-vendor" { } ''
      cp -R ${src} $out
      chmod -R u+w $out
      cp -R ${webAccessModules} $out/packages/choco-pi-web-access/node_modules
      cp -R ${extensionsModules} $out/extensions/node_modules
      for dir in packages/choco-pi-web-access extensions; do
        if [ ! -d "$out/$dir/node_modules" ]; then
          echo "piVendor: $out/$dir/node_modules is missing after the copy" >&2
          exit 1
        fi
      done
    '';

  # Always-loaded rules for both tools. Every byte is paid on every request, so
  # the build fails past the limit instead of letting the file grow back.
  sharedAgentRules = ./configs/.agents/AGENTS.md;
  claudeUserRulesLimit = 6000;
  claudeUserRules =
    let
      size = builtins.stringLength (builtins.readFile sharedAgentRules);
    in
    if size > claudeUserRulesLimit then
      throw "nix/home/configs/.agents/AGENTS.md is ${toString size} bytes, over the ${toString claudeUserRulesLimit}-byte limit. Keep only what goes wrong without it; see docs/src/harness.md."
    else
      sharedAgentRules;

  # Response-shape rules, held apart from the rules files because the two tools
  # consume them differently. Claude has an output style layer whose whole body
  # is inserted into the system prompt and which wins over general formatting
  # guidance; Codex has no such layer, so the same body is appended to its
  # AGENTS.md. Editing this one file moves both.
  outputManner = ./configs/.agents/output-manner.md;
  claudeOutputStyle = pkgs.writeText "friendly-korean.md" (
    ''
      ---
      name: friendly-korean
      description: 다정한 동료처럼 쉬운 한국어로 말하는 출력 스타일이다. 코딩 지침을 유지한다.
      keep-coding-instructions: true
      ---

    ''
    + builtins.readFile outputManner
  );
  codexAgentRules = pkgs.writeText "AGENTS.md" (
    (builtins.readFile sharedAgentRules)
    + "\n"
    + (builtins.readFile ./configs/codex/AGENTS.md)
    + "\n"
    + (builtins.readFile outputManner)
  );
  # Pi has no output style layer either, and reads ~/.pi/agent/AGENTS.md.
  piAgentRules = pkgs.writeText "AGENTS.md" (
    (builtins.readFile sharedAgentRules) + "\n" + (builtins.readFile outputManner)
  );
  codexConfig = pkgs.writeText "codex-config.toml" (
    builtins.replaceStrings
      [ "@codexConfig@" "@dotfilesConfig@" ]
      [
        "${config.home.homeDirectory}/.codex/config.toml"
        "${config.home.homeDirectory}/.dotfiles/.codex/config.toml"
      ]
      (builtins.readFile ./configs/codex/config.toml)
  );

  # Skills, defined once and linked into both tools' skill trees below. Local
  # skills point at the whole directory (each holds SKILL.md plus optional
  # references/); vendored ones point into their fetched store paths.
  # Every local skill is a subdirectory of ONE store copy of the skills tree,
  # so a script that imports a sibling skill by relative path
  # (design-review -> ../artificier-comparison) resolves after node follows
  # the ~/.claude/skills symlink to its real path, exactly as it does in the repo.
  # Fails the build when a skill's frontmatter, localSkill line or relative
  # link is broken (scripts/skills-check.py).
  checkedSkills = pkgs.runCommand "agent-skills" { nativeBuildInputs = [ pkgs.python3 ]; } ''
    python3 -I ${../../scripts/skills-check.py} ${./configs/.agents/skills} ${./default.nix}
    cp -r ${./configs/.agents/skills} $out
  '';
  localSkill = name: "${checkedSkills}/${name}";
  skills = {
    open-pr = localSkill "open-pr";
    land-pr = localSkill "land-pr";
    jira-master = localSkill "jira-master";
    component-pixel-review = localSkill "component-pixel-review";
    design-review = localSkill "design-review";
    artificier-comparison = localSkill "artificier-comparison";
    reverse-engineer-anything = localSkill "reverse-engineer-anything";
    slack-messaging = localSkill "slack-messaging";
    worktree = localSkill "worktree";
    articulate = localSkill "articulate";
    modularize-by-domain = localSkill "modularize-by-domain";
    visual-explainer = localSkill "visual-explainer";
    prompt-authoring = localSkill "prompt-authoring";
    ui-automation = localSkill "ui-automation";
    record-replay = localSkill "record-replay";
    e2e-session-replay = localSkill "e2e-session-replay";
    metro-wait = localSkill "metro-wait";
    quint-verify = localSkill "quint-verify";
    copy-sync = localSkill "copy-sync";
    apology = localSkill "apology";
    # The name the user types.
    "시말서" = localSkill "apology";
    benchmark-checklist = localSkill "benchmark-checklist";
    skill-creator = "${anthropicsSkills}/skills/skill-creator";
    ego-browser = "${egoBrowserRelease}/agent-skills/ego-browser";
    modern-web-guidance = modernWebGuidanceSkill;
  };

  # Link every skill into both tools' trees: Claude reads ~/.claude/skills,
  # Codex reads ~/.agents/skills (same SKILL.md format, follows symlinks).
  # ego lite writes its own ego-browser skill as a real directory into both
  # trees when it installs ~/.local/bin/ego-browser, which blocks activation
  # ("would be clobbered"), so the pinned release copy overwrites it.
  appWrittenSkills = [ "ego-browser" ];
  skillFiles = lib.foldlAttrs (
    acc: name: src:
    let
      force = lib.elem name appWrittenSkills;
    in
    acc
    // {
      ".claude/skills/${name}" = {
        source = src;
        inherit force;
      };
      ".agents/skills/${name}" = {
        source = src;
        inherit force;
      };
    }
  ) { } skills;
in
{
  imports = [
    ./programs/antigravity.nix
    ./programs/figma-cli.nix
    ./programs/git.nix
    ./programs/jira-cli.nix
    ./programs/nushell.nix
    ./programs/starship.nix
    ./programs/t3code.nix
    ./programs/telemetry.nix
    ./programs/zellij.nix
  ];

  home.username = "ranolp";
  home.stateVersion = "24.11";

  home.packages = with pkgs; [
    age
    # Composes the synchronized-video comparisons built by the artificier-comparison skill.
    ffmpeg
    gnupg
    nix-your-shell
  ];

  home.file = lib.mkMerge [
    {
      ".codex/AGENTS.md".source = codexAgentRules;
      ".codex/agents/code-reviewer.toml".source = ./configs/codex/agents/code-reviewer.toml;
      ".codex/agents/prose-editor.toml".source = ./configs/codex/agents/prose-editor.toml;
      ".codex/agents/oracle.toml".source = ./configs/codex/agents/oracle.toml;
      # Claude gets this skill from its frontend-design plugin.
      ".agents/skills/frontend-design".source = "${anthropicsSkills}/skills/frontend-design";
      ".profile".text = ''
        export PATH="$HOME/.local/bin:$HOME/.local/share/mise/shims:$PATH"
      '';
      ".claude/CLAUDE.md".source = claudeUserRules;
      ".claude/statusline.sh" = {
        source = ./configs/claude/statusline.sh;
        executable = true;
      };
      ".claude/hooks/bash-guards.py" = {
        source = ./configs/claude/hooks/bash-guards.py;
        executable = true;
      };
      ".claude/hooks/git-push-guard.py" = {
        source = ./configs/claude/hooks/git-push-guard.py;
        executable = true;
      };
      ".claude/hooks/command_cwd.py".source = ./configs/claude/hooks/command_cwd.py;
      # This machine's package set is declared (mise-global.toml, homebrew
      # lists, the flake). An imperative install lands outside all three, so
      # the guard denies one and names the file to edit instead.
      ".claude/hooks/declarative-package-guard.py" = {
        source = ./configs/claude/hooks/declarative-package-guard.py;
        executable = true;
      };
      # Denies a commit to a github.com/RanolP/ repo whose staged diff adds a
      # secret or a denylisted private identifier.
      ".claude/hooks/leak-guard.py" = {
        source = ./configs/claude/hooks/leak-guard.py;
        executable = true;
      };
      # A flake reads the git tree, so a new file that was never staged is
      # invisible to the rebuild. Stage the untracked ones before it runs.
      ".claude/hooks/flake-stage-guard.py" = {
        source = ./configs/claude/hooks/flake-stage-guard.py;
        executable = true;
      };
      # Deny --no-verify and force-push. Separate from git-push-guard because
      # that hook's .nanno-workers.json bypass must not reach these two.
      ".claude/hooks/git-integrity-guard.py" = {
        source = ./configs/claude/hooks/git-integrity-guard.py;
        executable = true;
      };
      ".claude/hooks/nsc-guard.py" = {
        source = ./configs/claude/hooks/nsc-guard.py;
        executable = true;
      };
      # A registry publish is irreversible: the user runs it as `! <command>`.
      ".claude/hooks/publish-guard.py" = {
        source = ./configs/claude/hooks/publish-guard.py;
        executable = true;
      };
      ".claude/hooks/gui-launch-guard.py" = {
        source = ./configs/claude/hooks/gui-launch-guard.py;
        executable = true;
      };
      ".claude/hooks/sim-boot-guard.py" = {
        source = ./configs/claude/hooks/sim-boot-guard.py;
        executable = true;
      };
      # Hard-deny ssh: promote it to the user's own TTY via `! ssh ...`.
      ".claude/hooks/ssh-guard.py" = {
        source = ./configs/claude/hooks/ssh-guard.py;
        executable = true;
      };
      # Keep 시말서 records in .apologies/ from reaching any outbound channel.
      ".claude/hooks/apology-leak-guard.py" = {
        source = ./configs/claude/hooks/apology-leak-guard.py;
        executable = true;
      };
      # Deny direct edits to ~/.claude/ -- the repo is the source of truth.
      ".claude/hooks/claude-dir-edit-guard.py" = {
        source = ./configs/claude/hooks/claude-dir-edit-guard.py;
        executable = true;
      };
      # Snapshot MCP token health before the session connects, so an "it logged
      # out again" report separates an expired token from a failed refresh.
      ".claude/hooks/mcp-auth-log.py" = {
        source = ./configs/claude/hooks/mcp-auth-log.py;
        executable = true;
      };
      # Deny Slack write tools when the call comes from a subagent.
      ".claude/hooks/slack-subagent-guard.py" = {
        source = ./configs/claude/hooks/slack-subagent-guard.py;
        executable = true;
      };
      # Keep Claude Code's Rex pane tinted for the cwd or file it just touched.
      ".claude/hooks/rex-project-theme.py" = {
        source = ./configs/claude/hooks/rex-project-theme.py;
        executable = true;
      };
      # wayseeker keeps the user's instructions as a logic ledger per session.
      ".claude/mods/wayseeker".source = ./configs/claude/mods/wayseeker;
      # resources tracks owned processes and cross-session mutexes per session.
      ".claude/mods/resources".source = ./configs/claude/mods/resources;
      # summation-panel: one auto-opened pane of usage, subagents, dotfiles version, and wayseeker state read from disk.
      ".claude/mods/summation-panel".source = ./configs/claude/mods/summation-panel;
      # ask-later: a non-blocking AskUserQuestion; the model queues questions
      # and keeps working, and /answers walks them when the user chooses.
      ".claude/mods/ask-later".source = ./configs/claude/mods/ask-later;
      # wakatime: in-process WakaTime heartbeat (replaces the claude-code-wakatime plugin, which spawned a node process per hook)
      ".claude/mods/wakatime".source = ./configs/claude/mods/wakatime;
      # Reuse the Claude policy scripts; the Codex adapter translates tool payloads.
      ".codex/hooks/claude-hook-adapter.py" = {
        source = ./configs/codex/hooks/claude-hook-adapter.py;
        executable = true;
      };
      ".codex/hooks/command_cwd.py".source = ./configs/claude/hooks/command_cwd.py;
      ".codex/hooks/git-push-guard.py" = {
        source = ./configs/claude/hooks/git-push-guard.py;
        executable = true;
      };
      ".codex/hooks/git-integrity-guard.py" = {
        source = ./configs/claude/hooks/git-integrity-guard.py;
        executable = true;
      };
      ".codex/hooks/flake-stage-guard.py" = {
        source = ./configs/claude/hooks/flake-stage-guard.py;
        executable = true;
      };
      ".codex/hooks/ssh-guard.py" = {
        source = ./configs/claude/hooks/ssh-guard.py;
        executable = true;
      };
      ".codex/hooks/declarative-package-guard.py" = {
        source = ./configs/claude/hooks/declarative-package-guard.py;
        executable = true;
      };
      ".codex/hooks/claude-dir-edit-guard.py" = {
        source = ./configs/claude/hooks/claude-dir-edit-guard.py;
        executable = true;
      };
      # A three-day transcript audit counted 414
      # throwaway python3 file edits at a 2.45s median against 88 Edit calls at
      # a 0.11s median. Where the work genuinely has to stay in the shell, this
      # gives it an edit primitive with the safety properties of the Edit tool
      # -- exactly one match or a loud refusal, an atomic write, and a diff of
      # what changed -- computed locally, with no model call, no network, and
      # no file contents leaving the machine.
      ".local/bin/fast-apply" = {
        source = ./configs/bin/fast-apply;
        executable = true;
      };
      # Checks hand-synced copies across repos that deliberately share no package.
      ".local/bin/copy-sync-check" = {
        source = ./configs/bin/copy-sync-check;
        executable = true;
      };
      ".local/bin/rex-project-theme" = {
        source = ./configs/bin/rex-project-theme;
        executable = true;
      };
      # Agent descriptions always load into the system prompt -- there is no
      # hidden-but-spawnable mode -- so only agents that actually get spawned
      # are deployed here. The 12 vendored im-not-ai humanize workers were
      # dropped in 2026-09: 0 spawns and 0 humanize skill invocations across
      # 437 recorded sessions, at ~360 tokens of every session's first request.
      ".claude/agents".source = ./configs/claude/agents;
      # The owner's style rubric: code-reviewer reads it at this path. It sits
      # outside agents/ because every .md there is read as an agent definition.
      ".claude/shared/style-rules.md".source = ./configs/claude/shared/style-rules.md;
      # One explicit entry per style, never directory recursion: every file here
      # shows up in the /config picker, and settings.json's "outputStyle" names
      # the one whose body goes resident.
      ".claude/output-styles/friendly-korean.md".source = claudeOutputStyle;
      ".pi/agent/vendor/choco-pi".source = piVendor;
      ".pi/agent/AGENTS.md".source = piAgentRules;
      ".gnupg/gpg-agent.conf".source = ./configs/gnupg/gpg-agent.conf;
    }
    skillFiles
  ];

  # opencode's shared config; its rea MCP server resolves `rea` from the mise
  # shims on PATH.
  xdg.configFile."opencode/opencode.jsonc".source = ./configs/opencode/opencode.jsonc;
  xdg.configFile."rex/init.lua".source = ./configs/rex/init.lua;

  # This repo is public, so a skill whose existence is private lives in
  # ~/.claude-personal/private-skills/<name>/ and is only linked from here. A
  # name this repo already ships wins over the private one.
  home.activation.privateSkills = lib.hm.dag.entryAfter [ "linkGeneration" ] ''
    privSkills="$HOME/.claude-personal/private-skills"
    for tree in "$HOME/.claude/skills" "$HOME/.agents/skills"; do
      run mkdir -p "$tree"
      for link in "$tree"/*; do
        case "$(readlink "$link" || true)" in
          "$privSkills"/*) [ -e "$link" ] || run rm -f "$link" ;;
        esac
      done
      for dir in "$privSkills"/*/; do
        [ -f "$dir/SKILL.md" ] || continue
        dest="$tree/$(basename "$dir")"
        if [ -e "$dest" ] && [ "$(readlink "$dest" || true)" != "''${dir%/}" ]; then
          warnEcho "private skill skipped, name already taken: $dest"
          continue
        fi
        run ln -sfn "''${dir%/}" "$dest"
      done
    done
  '';

  # Claude Code rewrites ~/.claude/settings.json at runtime (model selection,
  # approved permissions), so it can't be a read-only home.file symlink: the
  # runtime write clobbers the symlink into a regular file, and the NEXT
  # activation then hits that unexpected file and silently aborts the whole
  # ~/.claude relink -- which is why edits to CLAUDE.md/agents stopped taking.
  # Generate it as a writable copy instead (same rationale as codexConfig below):
  # repo settings are the source of truth, re-asserted on every rebuild; Claude
  # owns any runtime drift (e.g. model) in between rebuilds.
  home.activation.claudeSettings = lib.hm.dag.entryAfter [ "writeBoundary" ] ''
    out="$HOME/.claude/settings.json"
    priv="$HOME/.claude-personal/settings.private.json"
    run mkdir -p "$HOME/.claude"
    run rm -f "$out"
    run install -m 0644 ${./configs/claude/settings.json} "$out"
    # This repo is public, so employer-internal names (plugin ids, marketplace
    # ids) stay out of it and live in the private overlay instead. Recursive
    # merge, overlay wins, so it adds keys without restating the repo's.
    if [ -f "$priv" ]; then
      run sh -c '${pkgs.jq}/bin/jq -s ".[0] * .[1]" "$0" "$1" > "$0.merged" && mv "$0.merged" "$0"' "$out" "$priv"
    fi
    # Employer-internal Claude Code plugins, declared by pinned commit in the
    # private overlay and loaded through CLAUDE_CODE_PLUGIN_DIRS (format in
    # the script's header).
    if [ -f "$HOME/.claude-personal/plugins.private.json" ]; then
      run env PATH="${pkgs.git}/bin:${pkgs.gh}/bin:${pkgs.jq}/bin:/usr/bin:/bin" \
        sh ${./configs/claude/private-plugins.sh} \
        "$HOME/.claude-personal/plugins.private.json" "$out"
    fi
    # Same public-repo rationale for patches that can't be expressed as settings
    # keys: this repo stays generic and the host-private script names the
    # internal plugins it touches. Optional -- absent on hosts that need none.
    # Activation runs with a bare PATH that carries no python3 or jq, so the
    # interpreters the script may need are handed to it explicitly rather than
    # left for it to find (`python3: command not found`, 2026-09-01).
    if [ -x "$HOME/.claude-personal/post-activate.sh" ]; then
      run env PATH="${pkgs.python3}/bin:${pkgs.jq}/bin:$PATH" \
        "$HOME/.claude-personal/post-activate.sh"
    fi
  '';

  # claude comes from mise's aqua backend (mise-global.toml), so an npm-global
  # copy under node/<ver>/lib/node_modules is always undeclared -- and harmful,
  # because mise orders node/<ver>/bin ahead of mise/shims and the copy wins the
  # bare name. DISABLE_AUTOUPDATER (zsh .zshenv, nushell env, ~/.local/bin/claude)
  # stops anything from writing one; this sweep clears what a stray `npm i -g` or
  # a pre-fix process already left, on every rebuild.
  home.activation.pruneNpmGlobalClaude = lib.hm.dag.entryAfter [ "writeBoundary" ] ''
    for pkgdir in "$HOME"/.local/share/mise/installs/node/*/lib/node_modules/@anthropic-ai/claude-code; do
      [ -e "$pkgdir" ] || continue
      nodedir="''${pkgdir%/lib/node_modules/@anthropic-ai/claude-code}"
      run rm -rf "$pkgdir"
      if [ -L "$nodedir/bin/claude" ]; then
        run rm -f "$nodedir/bin/claude"
      fi
    done
  '';

  home.activation.nixYourShellCache = lib.hm.dag.entryAfter [ "writeBoundary" ] ''
    mkdir -p "$HOME/.cache"
    ${pkgs.nix-your-shell}/bin/nix-your-shell nu > "$HOME/.cache/nix-your-shell.nu" 2>/dev/null || touch "$HOME/.cache/nix-your-shell.nu"
  '';

  # Codex CLI config: not symlinked. Codex rewrites ~/.codex/config.toml at
  # runtime (project trust, TUI state), and trust entries are absolute paths
  # specific to this machine, so they must stay uncommitted. We generate
  # config.toml on activation = repo settings + ONLY the [projects.*] trust
  # blocks from the uncommitted ~/.codex/config.local.toml (other keys there are
  # ignored, so repo settings always win). Edit config.local.toml by hand to add
  # trusted projects; everything else in ~/.codex stays owned by Codex.
  home.activation.codexConfig = lib.hm.dag.entryAfter [ "writeBoundary" ] ''
    codexDir="$HOME/.codex"
    out="$codexDir/config.toml"
    localTrust="$codexDir/config.local.toml"
    run mkdir -p "$codexDir"
    # Drop any leftover read-only symlink from previous management.
    [ -L "$out" ] && run rm -f "$out"
    run install -m 0644 ${codexConfig} "$out"
    if [ -f "$localTrust" ]; then
      {
        echo ""
        ${pkgs.gawk}/bin/awk '/^\[/ { keep = ($0 ~ /^\[projects\./ || ($0 ~ /^\[mcp_servers\./ && $0 !~ /^\[mcp_servers\."?atlassian("|\]|\.)/)) } keep' "$localTrust"
      } >> "$out"
    fi
  '';

  # ~/.npmrc is partly managed: `npm login` and `npm config set` write to it,
  # so it is a real file, and activation only adds a repo key that the file
  # does not have yet. A key npm wrote (a login token) wins over the repo
  # default. Tokens default to the environment (~/.secrets.env, gh auth token)
  # so no secret lands in the store; pnpm >= 10.34.2 expands ${...} only in
  # this user-level file, not in a repository's .npmrc.
  home.activation.npmrc = lib.hm.dag.entryAfter [ "linkGeneration" ] ''
    out="$HOME/.npmrc"
    if [ -L "$out" ]; then
      run cp "$(readlink "$out")" "$out.tmp"
      run rm -f "$out"
      run mv "$out.tmp" "$out"
      run chmod 0600 "$out"
    fi
    [ -f "$out" ] || { run touch "$out"; run chmod 0600 "$out"; }
    while IFS= read -r line; do
      key="''${line%%=*}"
      grep -qF "$key=" "$out" || run sh -c 'printf "%s\n" "$1" >> "$0"' "$out" "$line"
    done < ${pkgs.writeText "npmrc-defaults" ''
      //registry.npmjs.org/:_authToken=''${NPM_TOKEN}
      //npm.pkg.github.com/:_authToken=''${GITHUB_TOKEN}
    ''}
  '';

  # Pi rewrites ~/.pi/agent/settings.json in place at runtime, so it is neither
  # a read-only link nor a full overwrite: keep every key Pi wrote and put the
  # repo keys on top (shallow merge, repo wins), the same as install.nu does on
  # Windows. The merged file is written beside the live one and moved over it,
  # so a failed merge leaves the live file untouched.
  home.activation.piSettings = lib.hm.dag.entryAfter [ "writeBoundary" ] ''
    piDir="$HOME/.pi/agent"
    out="$piDir/settings.json"
    repo=${./configs/pi/settings.json}
    run mkdir -p "$piDir"
    live="$out"
    [ -f "$live" ] || live=${pkgs.writeText "pi-settings-empty.json" "{}"}
    if ! run sh -c '${pkgs.jq}/bin/jq -s ".[0] + .[1]" "$1" "$2" > "$0.merged" && chmod 0644 "$0.merged" && mv "$0.merged" "$0"' "$out" "$live" "$repo"; then
      echo "piSettings: jq merge of $live (live) with $repo (repo) into $out failed; see the jq error above. $out is unchanged." >&2
      rm -f "$out.merged"
      exit 1
    fi
  '';

  # choco-pi-web-access reads ~/.pi/web-search.json and writes its curator
  # choices back, so merge like settings.json. webSearch.enabled = false keeps
  # web_search and source_check unregistered: web search goes through executor's
  # Parallel tools.
  home.activation.piWebSearch = lib.hm.dag.entryAfter [ "writeBoundary" ] ''
    piDir="$HOME/.pi"
    out="$piDir/web-search.json"
    repo=${./configs/pi/web-search.json}
    run mkdir -p "$piDir"
    live="$out"
    [ -f "$live" ] || live=${pkgs.writeText "pi-web-search-empty.json" "{}"}
    if ! run sh -c '${pkgs.jq}/bin/jq -s ".[0] + .[1]" "$1" "$2" > "$0.merged" && chmod 0600 "$0.merged" && mv "$0.merged" "$0"' "$out" "$live" "$repo"; then
      echo "piWebSearch: jq merge of $live (live) with $repo (repo) into $out failed; see the jq error above. $out is unchanged." >&2
      rm -f "$out.merged"
      exit 1
    fi
  '';

  # Pi also rewrites ~/.pi/agent/mcp.json (/mcp toggles, `pi mcp add`): keep
  # every server it wrote and put the repo's servers on top, as install.nu does.
  # The merge deletes nothing else, so name the retired direct `parallel` entry
  # (now behind `executor`) to drop it.
  home.activation.piMcp = lib.hm.dag.entryAfter [ "writeBoundary" ] ''
    piDir="$HOME/.pi/agent"
    out="$piDir/mcp.json"
    repo=${./configs/pi/mcp.json}
    run mkdir -p "$piDir"
    live="$out"
    [ -f "$live" ] || live=${pkgs.writeText "pi-mcp-empty.json" "{}"}
    if ! run sh -c '${pkgs.jq}/bin/jq -s ".[0] + .[1] + {mcpServers: ((.[0].mcpServers // {} | del(.parallel)) + .[1].mcpServers)}" "$1" "$2" > "$0.merged" && chmod 0600 "$0.merged" && mv "$0.merged" "$0"' "$out" "$live" "$repo"; then
      echo "piMcp: jq merge of $live (live) with $repo (repo) into $out failed; see the jq error above. $out is unchanged." >&2
      rm -f "$out.merged"
      exit 1
    fi
  '';

  programs.home-manager.enable = true;

  programs.mise = {
    enable = true;
    # The zsh `mise activate` hook is back: its startup deadlock was the nix
    # zsh 5.9 SIGCHLD race in $(...), gone since Apple's /bin/zsh is served
    # from the user profile (4f85605). The shims dir stays on PATH in .zshenv
    # as the tool source for NON-interactive zsh (Claude's Bash tool), which
    # skips .zshrc and never runs the hook. Nushell keeps shims only
    # (env.common.nu); its integration predates the same investigation and
    # nu's prompt already works without the hook.
    enableNushellIntegration = false;
    enableZshIntegration = true;
    # Shared tool versions live in ./mise-global.toml (single source, also read
    # by the Windows xpkg installer). Darwin-only tools are layered on here.
    globalConfig =
      let
        base = builtins.fromTOML (builtins.readFile ./mise-global.toml);
      in
      base
      // {
        tools =
          base.tools
          // lib.optionalAttrs pkgs.stdenv.hostPlatform.isDarwin {
            colima = "0.10.3";
            lima = "2.3.0";
            docker-cli = "29.10.1";
          };
      };
  };
}
