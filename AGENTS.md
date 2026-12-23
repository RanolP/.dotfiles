# dotfiles 규칙

- 이 저장소에서는 `main`에서만 작업하고 브랜치를 만들지 않는다. 작업 하나가 끝나면 묻지 않고 바로 `main`에 커밋한다. 다른 세션이 커밋하지 않은 변경을 stash하기 때문이다. push는 시켰을 때만 하며 절차는 스킬 `authorized-push`에 있다.
- `~/.claude/`와 `~/.codex/`의 파일은 여기서 만들어진다. 배포된 파일이 아니라 원본을 고친다: `nix/home/configs/claude/`, `nix/home/configs/codex/`, 두 도구가 함께 쓰는 `nix/home/configs/.agents/`.
- 패키지는 선언으로만 바꾼다. CLI는 `nix/home/mise-global.toml`, 앱과 formula는 `nix/darwin/default.nix`, nixpkgs는 `nix/flake.lock`, Windows는 `xpkg/windows/default.toml`(먼저 `docs/src/xpkg.md`를 읽는다)이다. Claude Code 플러그인은 commit SHA로 고정한다.
- 소스를 컴파일하지 않고 미리 빌드된 바이너리를 받는다. `--dry-run`의 "will be built"에 실제 패키지가 보이면 출처를 바꾼다.
- rebuild는 사용자가 한다. 넘기기 전에 `nix/`에서 아래 둘을 돌려 두 번째가 0으로 끝나는지 확인하고, 변경이 rebuild 뒤에 적용된다고 말한다.
  - `nix build .#darwinConfigurations.ranolp-work-MBP-26.system --dry-run`
  - `nix build .#darwinConfigurations.ranolp-work-MBP-26.system --no-link`
- rebuild 명령은 macOS `sudo darwin-rebuild switch --flake ~/.dotfiles/nix#ranolp-work-MBP-26`, Linux/WSL `home-manager switch --flake ~/.dotfiles/nix#ranolp-archwsl -b before-hm`, Windows `rebuild`다.
- 새 파일은 `REUSE.toml`의 맞는 블록에 추가한다. `reuse lint 2>&1 | grep <경로>`가 비어 있으면 된다. 옛 파일 때문에 전체 lint는 원래 실패한다.
- 훅은 등록하기 전에 `./scripts/verify-claude-hook.sh <훅 파일>`을 통과시킨다. 잘못된 Bash 훅은 모든 세션을 멈춘다. 절차는 스킬 `claude-hook-management`에 있다.

## 하니스를 고칠 때

- 다른 저장소에서도 맞는 말만 전역(`nix/home/configs/.agents/`)에 둔다. 이 저장소 이야기는 이 파일과 `.claude/skills/`에 둔다.
- 없으면 실제로 틀리는 것만 적는다. 사고 이야기는 `docs/src/agent-incidents.md`에 적는다.
- 설계 이유는 `docs/src/harness.md`에 있다.
