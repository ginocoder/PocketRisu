# Contributing to PocketRisu

[한국어](#한국어)

Thank you for helping PocketRisu. This page explains how issues and pull requests are handled, so you know what to expect before you spend time on a change.

This repository is a fork of [PocketRisu](https://github.com/PocketRisu/PocketRisu), based on upstream v1.17.0 at `40851fc9`. Upstream PocketRisu and RisuAI contributors created the underlying platform. The current line of work is `persistent-messaging`. Agent workflow, invariants, and verification gates are in [AGENTS.md](AGENTS.md). Architecture is in [README.md](README.md).

## Before you start

- **Bug reports** — include the PocketRisu version, how you installed it (portable, Docker, Termux, source), the browser/device you access it from, whether you connect remotely (Tailscale, tunnel, …), and any browser console or server log lines around the problem.
- **Larger changes** — for new features, storage/format changes, or anything that touches many files, please open an issue first so we can agree on the direction. Small fixes and translations can go straight to a pull request.

## How pull requests are handled

- **Merged as is** — focused bug fixes, translations, documentation, and other clear changes are merged with your authorship kept. We may squash the commits or tidy the title, and add follow-up commits ourselves (tests, small adjustments) instead of asking you for another round.
- **Reworked by us** — when a change affects data compatibility, the storage format, or a large part of the code, we may re-implement the idea to fit the codebase's conventions instead of merging the branch. When we do, we credit you: a `Co-authored-by:` trailer on the commit, a mention in the release notes, and a comment on your pull request linking the commit that landed it.
- **Not taken** — if a change does not fit the project's direction, we close it with the reason.

## What we look for

- **Node.js only.** PocketRisu runs as a Node.js server and is used from a browser, often remotely on a phone. Please don't add branches for Tauri, Capacitor, or the hosted web version.
- **Existing data stays readable.** Users update with their `save` folder in place and move data with `.bin` backups. A change must keep existing save folders and backups working, including backups from upstream RisuAI, and PocketRisu backups must stay importable by upstream RisuAI.
- **Small upstream diff.** Avoid restructuring code that mirrors upstream RisuAI unless the change needs it.
- **Synthetic fixtures only.** Use the tracked files under `test/fixtures/characters/`. Do not commit real character cards, backups, secrets, `.env`, user data, `save/`, or local development directories.
- **Safe defaults.** Keep headless generation and proactive outreach off unless a change is explicitly about those features, and keep them disabled in example configuration.
- **Browser and Node parity.** Character processing and Hypa memory processing must stay aligned across the browser and Node runtimes.
- **Checks pass.** Use Node.js 24 and `pnpm` (not npm). Enable Corepack, install with `pnpm install --frozen-lockfile`, then run `pnpm check`, `pnpm build`, `pnpm test`, and `pnpm test:compat` before opening the pull request. Also run `pnpm test:server` when the change touches server code.
- **Target branch.** Open pull requests against `persistent-messaging`. Create a feature branch; do not commit directly to `persistent-messaging`.

---

## 한국어

PocketRisu에 기여해 주셔서 감사합니다. 변경에 시간을 쓰기 전에 이슈와 PR이 어떻게 처리되는지 알 수 있도록 정리한 문서입니다.

이 저장소는 [PocketRisu](https://github.com/PocketRisu/PocketRisu) 포크이며, 업스트림 PocketRisu v1.17.0(`40851fc9`)을 기준으로 합니다. 기반 플랫폼은 업스트림 PocketRisu와 RisuAI 기여자들이 만들었습니다. 현재 작업 브랜치는 `persistent-messaging`입니다. 에이전트 작업 방식, 불변 조건, 검증 절차는 [AGENTS.md](AGENTS.md)를, 구조는 [README.md](README.md)를 참고해 주세요.

### 시작하기 전에

- **버그 제보** — PocketRisu 버전, 설치 방식(포터블·Docker·Termux·소스), 접속하는 브라우저/기기, 원격 접속 여부(Tailscale, 터널 등), 문제 전후의 브라우저 콘솔이나 서버 로그를 함께 적어 주세요.
- **큰 변경** — 새 기능, 저장 구조·포맷 변경, 여러 파일에 걸친 변경은 먼저 이슈로 방향을 맞춰 주세요. 작은 수정과 번역은 바로 PR을 보내셔도 됩니다.

### PR 처리 방식

- **그대로 머지** — 범위가 분명한 버그 수정, 번역, 문서 등은 작성자 정보를 유지한 채 머지합니다. 커밋을 하나로 합치거나 제목을 다듬을 수 있고, 테스트나 작은 보완은 다시 요청하지 않고 저희가 후속 커밋으로 처리합니다.
- **저희가 다시 구현** — 데이터 호환성이나 저장 구조, 코드의 넓은 범위에 영향을 주는 변경은 브랜치를 머지하는 대신 코드베이스 관례에 맞춰 아이디어를 다시 구현할 수 있습니다. 이 경우 반드시 크레딧을 남깁니다: 커밋의 `Co-authored-by:`, 릴리즈 노트 언급, 그리고 반영된 커밋 링크를 PR에 코멘트로 남깁니다.
- **반영하지 않음** — 프로젝트 방향과 맞지 않으면 사유를 남기고 닫습니다.

### 기준

- **Node.js 전용.** PocketRisu는 Node.js 서버로 실행하고 브라우저(주로 휴대폰 원격 접속)로 사용합니다. Tauri·Capacitor·웹 버전용 분기는 추가하지 말아 주세요.
- **기존 데이터는 계속 읽혀야 합니다.** 사용자는 `save` 폴더를 둔 채 업데이트하고, `.bin` 백업으로 데이터를 옮깁니다. 기존 save 폴더와 백업(원본 RisuAI 백업 포함)이 그대로 동작해야 하고, PocketRisu 백업은 원본 RisuAI에서도 가져올 수 있어야 합니다.
- **업스트림과의 차이는 작게.** 원본 RisuAI와 같은 구조의 코드는 꼭 필요할 때만 재구성해 주세요.
- **합성 픽스처만 사용.** `test/fixtures/characters/`의 추적 파일을 사용하고, 실제 캐릭터 카드·백업·비밀값·`.env`·사용자 데이터·`save/`·로컬 개발 디렉터리는 커밋하지 마세요.
- **안전한 기본값.** 헤드리스 생성과 선제 연락은 해당 기능을 다루는 변경이 아니면 꺼 두고, 예시 설정에서도 비활성으로 유지해 주세요.
- **브라우저와 Node 동작 일치.** 캐릭터 처리와 Hypa 메모리 처리는 브라우저와 Node 런타임에서 같아야 합니다.
- **검사 통과.** Node.js 24와 npm 대신 `pnpm`을 사용하고, Corepack을 켠 뒤 `pnpm install --frozen-lockfile`로 설치하세요. PR 전에 `pnpm check`, `pnpm build`, `pnpm test`, `pnpm test:compat`를 실행하고, 서버 코드를 바꿨다면 `pnpm test:server`도 실행해 주세요.
- **대상 브랜치.** `persistent-messaging`으로 PR을 열어 주세요. 기능 브랜치를 만들고, `persistent-messaging`에 직접 커밋하지 마세요.
