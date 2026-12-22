# 앱 로고 / App logo

| 파일 | 크기 | 용도 |
|---|---|---|
| `pii-scanner-logo.svg` | 560×560 (원본) | 원본 소스. 모듈 아이콘도 이 SVG를 씁니다 |
| `pii-scanner-logo.png` | 560×560 | Marketplace·Developer Console 업로드용 |
| `pii-scanner-logo-144.png` | 144×144 | 작은 아이콘 |
| `pii-scanner-logo-48.png` | 48×48 | 작은 아이콘 |

로고에 그라데이션 타일 배경이 들어 있어 Jira 밝은·어두운 테마 모두에서 보입니다.

## 모듈 아이콘 (manifest.yml)

`static/main/public/icons/pii-scanner-logo.svg` 를 빌드 결과(`static/main/build/icons/`)에 함께 넣고,
`main` 리소스 기준 상대 경로로 가리킵니다.

```yaml
icon: resource:main;icons/pii-scanner-logo.svg
```

- 적용: `jira:issuePanel`, `jira:adminPage`, `rovo:agent`
- `jira:globalPage`는 모듈 단위 `icon` 속성이 없습니다(하위 페이지 `pages[]`에만 있음).
- 문법: https://developer.atlassian.com/platform/forge/custom-ui/#icons
- 로고를 바꾸면 여기 원본과 `static/main/public/icons/` 둘 다 바꿉니다.

## 앱 아이콘 (Marketplace / Developer Console)

Developer Console의 앱 아이콘과 Marketplace 등록 아이콘은 manifest로 설정되지 않습니다.
앱 소유자가 Developer Console·Marketplace 화면에서 `pii-scanner-logo.png` 를 직접 올립니다.

## 데이터 흐름 그림 / Data flow diagram

| 파일 | 크기 | 용도 |
|---|---|---|
| `data-flow.svg` | 1200×630 | 영상·Devpost·발표용. 입력(첨부파일·이슈 본문) → 메모리에서 탐지 → 건수만 남고 값은 버려짐 |

내용은 [PRIVACY.md](../../PRIVACY.md)의 Mermaid 그림과 같습니다. 글꼴은 시스템 sans-serif라 따로 넣지 않습니다.
PNG가 필요하면 브라우저로 열어 캡처하거나 `rsvg-convert -w 2400 data-flow.svg -o data-flow.png`로 바꿉니다.
