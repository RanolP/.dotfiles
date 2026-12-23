# 사용자가 직접 쓴 본문

에이전트가 쓴 초안 약 2,900바이트를 사용자가 약 400바이트로 다시 쓴 것이다. 다룬 범위는 같다.

```markdown
## 개요

v2 문서에 있는 VideoSource 개념을 사전 도입해 HttpSource, unstable_LocalSource를 구현한다.

## 작업 내역

- JS → Native: `source`를 Externally Tagged `{ http } | { local }` Union으로 전송한다.
- iOS DRM Key 리팩토링: Online/Offline DRM struct 각각이 ContentKeyResponder를 구현하도록 추상화한다.
- **[BREAKING]** 키 없는 오프라인 재생을 만료로 처리한다.
  - 저장된 키가 없는 보호 다운로드는 저장된 토큰으로 Online DRM 라이선스를 받아 재생되고 있었다.
  - 이는 오프라인 재생을 예상하는 사용자에게 혼동을 주므로 만료 처리한다.
- 네이티브 Source 형태가 바뀌었기 때문에
  - 네이티브 계약 버전을 1 올린다.
  - 기존 prop을 변환하는 경로를 추가한다.
```

수치는 이렇게 쓴다.

```markdown
### 실측 결과

- 빌드 시간 : 20분 -> 10분 (-50%p)
- 캐시 적중 태스크 : 700개 -> 450개 (-36%p)

증거: 1회차 (링크), 2회차 (링크)
```
