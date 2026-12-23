---
name: worktree
description: 이 컴퓨터에서 git worktree를 만들고 정리하는 방법. worktree를 만들기 전, 그 안에서 출력 경로를 바꿔 빌드하기 전, worktree를 정리하거나 디스크 공간을 비울 때 읽는다.
---

# Worktree

## 만들기

```sh
git fetch --prune
git coworktree add <저장소>/.claude/worktrees/<이름> -b claude/<이름> origin/<기본 브랜치>
```

- `git coworktree`는 파일을 CoW로 복제하고 `.worktreeinclude`에 적힌 무시된 파일(`.env`, `node_modules` 등)도 가져온다. 없으면 `git worktree add`를 쓴다.
- `claude/local-dev`의 일을 워커에게 나눠 맡길 때는 그 브랜치의 최신 커밋에서 시작한다.
- Claude Code가 만든 worktree의 `node_modules`, `android`, `ios`는 메인 체크아웃을 가리키는 심볼릭 링크다. 거기서 네이티브 빌드를 하면 메인 체크아웃에 쓴다.
- stash, 브랜치, 훅, git 설정은 모든 worktree가 함께 쓴다.
- 스크래치패드에 만든 worktree는 재부팅하면 사라진다. 바뀐 것은 바로 커밋한다.

## 빌드 출력

도구의 기본 출력 위치를 그대로 쓴다. Xcode에는 `-derivedDataPath`를 주지 않는다. 경로를 꼭 바꿔야 하면 `~/syncthing/Projects/.stignore-shared`의 규칙에 걸리는 이름만 쓴다. 규칙에 없는 `ios/build-dd` 때문에 worktree마다 파일 6만 개가 동기화되어 Mac이 느려진 적이 있다.

## 정리하기

커밋하지 않은 변경과 push하지 않은 커밋은 지우면 되찾을 수 없다. 먼저 조사하고, 보여 준 다음 지운다.

```sh
df -h /
git fetch --prune
git worktree prune
bash <이 스킬 폴더>/scripts/worktree-audit.sh -b origin/<PR의 base> <저장소>
```

조사 스크립트는 아무것도 지우지 않고 worktree마다 한 줄을 출력한다. `BUCKET`이 판단이다.

- `safe`: 병합됐고 깨끗하다.
- `safe-after-scratch`: 병합됐고 추적하지 않는 파일만 남았다. 그 파일 목록을 보여 준다.
- `verify-recent-chat`: 최근 나흘 안에 어떤 세션이 썼다. 그 대화 기록을 읽고 아직 쓰는지 확인한다.
- `hold-wip`, `hold-open-pr`, `review`: 남긴다. 무엇이 들어 있는지 알린다.

worktree마다 경로, 브랜치, 판단, 이유를 한 줄로 보여 주고, 열어 둔 세션이 쓰는 것이 있는지 물은 뒤 끝난 것만 지운다.

```sh
git worktree remove <경로>     # 변경이 남아 있으면 거부한다
git branch -d <브랜치>         # 조사 결과가 MERGED=squash일 때만 -D를 쓴다
```

- 거부당하면 `--force`나 `rm -rf`로 넘어가지 말고 이유를 알린다.
- 잠긴 worktree와 병합 여부를 확인하지 못한 worktree는 남긴다.
- 끝나면 `df -h /`로 비운 용량을 알린다. `du`는 CoW로 복제한 파일을 실제보다 크게 센다.

공간이 더 필요하면 시뮬레이터(`xcrun simctl delete unavailable`, `xcrun simctl runtime list`), `~/Library/Developer/Xcode/DerivedData`, 패키지 캐시의 크기를 재서 보여 주고, 사용자가 고른 것만 지운다.
