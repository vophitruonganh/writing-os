# writing-os — Build Specification

> **Cách dùng file này:** đặt ở root repo, tham chiếu từ `CLAUDE.md` của repo
> (`Đọc writing-os-build-spec.md trước khi làm bất kỳ task nào`). Mỗi session code làm việc
> theo đúng một Phase ở mục 9 — không nhảy phase, không mở rộng scope ngoài Definition of Done.

- **Status:** v2 — đã chốt kiến trúc và thứ tự build, chưa bắt đầu code
- **Reference pattern:** https://github.com/jangtrinh/design-os (mượn kiến trúc, không mượn maturity claims)
- **Ngày:** 2026-08-13

### Thay đổi so với v1

v1 đúng ở tầng nguyên tắc nhưng có ba lỗi thiết kế và một lỗi thứ tự. v2 sửa cả bốn:

| # | Vấn đề trong v1 | Sửa trong v2 |
|---|---|---|
| 1 | Kernel phát verdict dựa trên field do chính agent ghi (`system_behavior_verified`, `truncation_checked`, `repair_rounds`) — gate là hình thức | Kernel sở hữu run directory `.wos/run/<id>/`, tự sản xuất mọi bằng chứng nó dùng để phán. Xem mục 4.5 |
| 2 | Không có baseline — bật CI trên corpus cũ sẽ ra hàng nghìn finding, team tắt cổng | Baseline ratchet có sẵn trong lệnh lint từ đầu; brownfield rollout là phase riêng. Xem mục 4.6 |
| 3 | Cổng "domain-agnostic" không bắt được vi phạm nó sinh ra để bắt (mục 4.3 của v1 hardcode chuỗi tiếng Việt vào kernel) | Cổng đổi thành: cấm string literal ngôn ngữ tự nhiên trong `src/`. Xem mục 2, nguyên tắc 2 |
| 4 | Xây contract/verdict (Phase 0) trước khi biết brief thật trông thế nào; corpus (Phase 2) đến sau | Đảo: corpus → glossary → lint → plugin → contract/verdict → brownfield → cross-product. Xem mục 9 |

**Bối cảnh đã chốt (ảnh hưởng trực tiếp đến thứ tự build):** hệ có **cả sản phẩm mới đang làm lẫn sản phẩm cũ đã chạy**. Hai loại này giữ hai vai khác nhau và không được trộn:

- **Sản phẩm cũ = nguồn tri thức.** Index để rút canonical term, đo drift, seed glossary. **Read-only, không gate** cho tới Phase E.
- **Sản phẩm mới = nơi cổng chạy thật đầu tiên.** Corpus sạch nên linter chạy ở mức `error` ngay từ ngày đầu, không cần baseline.

Tách vai như vậy khiến hai luồng không chặn nhau, và cổng được chứng minh trên corpus sạch trước khi phải đối mặt với corpus bẩn.

---

## 1. Mục tiêu & phạm vi

Xây một hệ thống UI/UX writing theo pattern của design-os: người dùng mô tả nhu cầu bằng
ngôn ngữ tự nhiên trong agent CLI (Claude Code), hệ thống generate copy đúng voice/terminology
của sản phẩm, và **mọi output phải đi qua deterministic gates trước khi được coi là đạt**.

Sản phẩm cuối gồm 3 artifact từ 1 repo:

1. **`wos` kernel** — npm CLI, deterministic, dùng chung cho agent runtime và GitLab CI
2. **Claude Code plugin** — distribution unit chính: commands + agents + skills + hooks
3. **MCP server** (optional, phase cuối) — wrapper mỏng trên kernel + corpus index, cho các surface ngoài Claude Code

**Non-goals (v1):**

- Không build CMS/TMS riêng — i18n files trong repo sản phẩm là source of truth
- Không build UI web cho writer — thao tác qua agent CLI và GitLab MR
- Không claim tự động hóa hoàn toàn — human ratify glossary, human review MR

**Bối cảnh vận hành:** 4 sản phẩm interconnected, 100+ services, song ngữ VI/EN,
stack self-hosted (GitLab, GLM 5.1/5.2), team 30–80 người (Dev/BA/PO/QA/UX).

---

## 2. Nguyên tắc kiến trúc (bất biến — mọi PR vi phạm là reject)

1. **Model không bao giờ đứng ở tầng verdict, và không bao giờ sản xuất bằng chứng cho verdict.**
   Verdict (`QUALIFIED` / `DRAFT_WITH_CONCERNS` / `BLOCKED_BY_EVIDENCE`) chỉ được emit bởi kernel,
   và kernel chỉ đọc artefact do **chính nó** ghi ra, hoặc do **người** ký. Field nào agent tự khai
   thì kernel không được dùng để phán. Đây là điểm v1 sai và là nguyên tắc quan trọng nhất của file này.

2. **Kernel domain-agnostic tuyệt đối.** Domain knowledge chỉ tồn tại dưới dạng data pack ở
   `knowledge/` hoặc project store. Cổng enforce: test fail build nếu `src/` chứa **string literal
   ngôn ngữ tự nhiên** — cụ thể là literal chứa ký tự ngoài ASCII, hoặc literal khớp danh sách
   cấm trong `tests/domain-leak.rules.json` (ví dụ "click here", "oops"). Chỉ có literal thuộc
   whitelist kỹ thuật (rule id, tên field, thông báo lỗi CLI) được phép. Cổng "src/ không import
   knowledge/" của v1 là cổng chết vì `knowledge/` là data chứ không phải module — bỏ.

3. **Emitter + linter cùng commit.** Mọi standard mới (rule viết, format, constraint) phải ship
   kèm lint rule + negative fixture trong cùng một commit. Rule chỉ nằm trong prose = không tồn tại.

4. **i18n files là source of truth.** Copy được ghi vào i18n files (JSON/YAML/ARB) trong repo sản
   phẩm, đi qua MR review như code.

5. **VI/EN là dimension gốc của contract**, không phải bước dịch cuối. Writer generate per-locale
   theo cùng structure contract. Dịch word-by-word là anti-pattern bị lint chặn.

6. **Writer/Curator tách biệt cơ học.** Hai agent khác system prompt, không share context; curator
   bị `disallowedTools: Write, Edit` — không thể sửa artifact.

7. **Kernel: zero runtime deps, no network, no model calls.** Mọi command trả JSON envelope +
   stable exit code (0 = pass, 1 = fail có finding, 2 = invalid input).

8. **Cổng mới vào ở mức `warn`, lên `error` sau khi đo false positive.** Không rule nào được
   sinh ra ở mức `error` trừ khi có fixture từ corpus thật. Áp dụng cho mọi heuristic rule.

---

## 3. Kiến trúc 4 plane

```
┌─────────────────────────────────────────────────────────────┐
│ ENTRY SURFACES                                              │
│   /copy:* intent · Figma/screenshots · evidence (tickets)   │
└───────────────────────────┬─────────────────────────────────┘
                            ▼
┌─────────────────────────────────────────────────────────────┐
│ ORCHESTRATION — host agent (Claude Code / GLM)              │
│   ┌──────────────────┐        ┌──────────────────────────┐  │
│   │ copy-writer      │        │ copy-curator             │  │
│   │ generate theo    │        │ chấm độc lập, có evidence│  │
│   │ contract         │        │ disallowedTools: Write   │  │
│   └──────────────────┘        └──────────────────────────┘  │
└───────────────────────────┬─────────────────────────────────┘
                            ▼  (Bash → wos CLI)
┌─────────────────────────────────────────────────────────────┐
│ KERNEL `wos` — deterministic, zero model calls              │
│   linters · schema validators · glossary compiler ·         │
│   corpus index · string-store adapter · RUN DIRECTORY       │
└───────────────────────────┬─────────────────────────────────┘
                            ▼
┌─────────────────────────────────────────────────────────────┐
│ DATA STORES                                                 │
│   knowledge core (patterns, domain packs — trong plugin)    │
│   project store  (writing/ — trong repo sản phẩm)           │
│   run store      (.wos/run/ — kernel sở hữu, gitignored)    │
│   i18n files     (source of truth — trong repo sản phẩm)    │
└───────────────────────────┬─────────────────────────────────┘
                            ▼
│ GITLAB CI — chạy lại `wos lint` trên mỗi MR chạm i18n files │
│ (enforcement point cuối). `wos delivery validate` CI job:   │
│ `ci/gitlab-wos-delivery.yml` (Phase E, task E3) — xem giới  │
│ hạn của lớp bù này ở §4.5                                   │
```

**Enforcement chỉ có một điểm chặn: CI.** Hook `PostToolUse` ở local là **cảnh báo**, không block.
Lý do: dev thêm key i18n liên tục trong lúc code; hook block sẽ khiến người ta tắt plugin trong
tuần đầu. Cổng chặn phải ở nơi không tắt được, tức là CI.

**`ci/gitlab-wos-delivery.yml` (Phase E) re-run `wos delivery validate` độc lập trên MR.** Job
**chỉ chạy trên `writing/delivery/**/*`** — hẹp hơn job lint có chủ đích (Phase E–F review finding
5): phần lớn MR chạm `locales/**/*` hay `writing/**/*` không hề có delivery nào để kiểm (sửa lỗi
chính tả, ghi baseline, sửa `bindings.jsonc`) — `wos-lint` đã gate nhóm đó rồi; job delivery chỉ
cần chạy đúng trên MR thật sự khai một delivery. Nó cần ba thứ mà một checkout CI sạch không có
sẵn:

- **Run id và hash của manifest.** Đọc từ trailer `Wos-Run-Id: <id>@<manifestHash>` ở commit cuối
  của MR, lấy qua biến dựng sẵn `$CI_COMMIT_MESSAGE`. Chọn commit trailer thay vì CI/CD variable
  ở cấp project hay MR vì variable đó chỉ tới được pipeline khi ai đó gõ tay vào form "Run
  pipeline" — đúng kiểu bước có thể tắt mà nguyên tắc "CI là điểm chặn không tắt được" ở trên cấm.
  Trailer đi kèm commit miễn phí, không cần cấu hình gì ở phía GitLab. `<manifestHash>` là sha256
  của `manifest.json` — cùng giá trị kernel ghi vào sidecar `.wos/run/<id>.manifest.sha256` (xem
  §4.5) — và CI so hash này với `manifest.json` đã commit **trước khi** copy gì vào `.wos/run/`,
  nên có một giá trị đối chiếu độc lập đi theo commit message, không chỉ nằm trong payload đang
  được kiểm (Phase E–F review finding 1).
- **Bằng chứng của run.** `.wos/run/<id>/` là thư mục kernel sở hữu và **gitignored** (§4.5) —
  checkout CI không bao giờ có nó. Quy ước duy nhất bù cho việc này: trước khi mở MR, copy
  `.wos/run/<id>/`, sidecar `.wos/run/<id>.manifest.sha256`, cùng `copy-brief.json` và
  `copy-contract.json` đã dùng vào
  `writing/delivery/<id>/{run,manifest.sha256,brief.json,contract.json}` và commit thư mục đó.
  Đây là ngoại lệ hẹp, có chủ đích — đúng một run của đúng một MR được commit, không phải biến
  `.wos/` thành nơi lưu trữ lâu dài. **Chưa có lệnh kernel nào lắp cây thư mục này hay tự in dòng
  trailer** — đây vẫn là quy ước thủ công, không phải automation (Phase E–F review finding 7); cho
  tới khi có `wos run export` (hay tương đương), job này không thể pass trên bất kỳ MR nào chỉ
  dùng đúng các lệnh repo này cung cấp.

MR chạm `writing/delivery/**/*` mà không có trailer, hoặc trailer trỏ tới run chưa commit bằng
chứng, hoặc `manifest.json` đã commit không khớp hash trong trailer, job **fail** thay vì skip —
im lặng bỏ qua job là cách một `QUALIFIED` chưa kiểm chứng lọt qua. Job exit đúng mã của
`wos delivery validate` (0 chỉ khi `QUALIFIED`, xem §4.5), không có `| tee` che mã thoát.

**Giới hạn còn lại** không phải "sáu điều kiện CI không thấy được" nữa — CI chạy
`wos delivery validate` trên toàn bộ run directory đã commit nên tính lại được cả mười bốn
condition. Giới hạn là: CI chỉ tính lại được **từ đúng bytes nó nhận**, và hash trong trailer chỉ
chặn được kiểu giả mạo *không* sửa luôn cả trailer — nếu bằng chứng, sidecar, và trailer bị làm
giả **cùng lúc, tự nhất quán, trước khi** commit, CI so hash vẫn khớp vì cả hai vế của phép so
đều nằm trong tay người giả mạo — cùng khoảng hở tamper-evidence, không phải tamper-proofing, đã
nêu ở §4.5.

---

## 4. Artifact 1 — Kernel `wos` (npm CLI)

### 4.1 Yêu cầu kỹ thuật

- TypeScript strict, build bằng `tsc`, **zero runtime dependencies**
- Không network, không model call, không đọc env ngoài `--flags` và stdin
- Output: JSON envelope thống nhất `{ command, verdict, findings[], meta }`
- Exit codes: `0` pass · `1` fail có findings · `2` invalid input/schema.
  **Lệnh thông tin không bao giờ exit `1`.** `wos index *` là công cụ đọc, findings của nó
  là dữ liệu chứ không phải thất bại; exit `1` dành riêng cho lệnh cổng (`lint`,
  `* validate`) từ Phase B trở đi. Trộn hai loại vào chung một quy ước exit code sẽ
  khiến CI không phân biệt được "có thứ đáng xem" với "phải chặn merge".
- **Lệnh cổng exit `1` khi và chỉ khi còn ít nhất một finding mức `error` sống sót qua
  baseline.** Finding mức `warn` vẫn in ra nhưng exit `0`. Không có ràng buộc này thì mọi
  rule heuristic mới đều chặn merge ngay khi ra đời, trái với nguyên tắc 8 — và hệ quả thực
  tế là team tắt cổng thay vì sửa rule.
- Mọi lint rule có id ổn định dạng `term/forbidden-synonym`, `i18n/missing-variable`
- Mọi finding có `severity: "error" | "warn" | "off"`, đọc từ config, không hardcode.
  Rule khai `defaultSeverity` và trả finding **không kèm severity**; engine mới là chỗ đóng
  dấu. Nhờ vậy một rule về mặt cấu trúc không thể tự nâng mình lên `error`, nên nguyên tắc
  8 là ràng buộc của máy chứ không phải lời hứa. `off` là giá trị hợp lệ: thiếu nó thì cách
  duy nhất để tắt một rule sai là xoá rule, và người ta sẽ tắt cả cổng thay vì làm vậy.
- Node ≥ 24 (dùng `node:sqlite` built-in cho corpus index). **Phải xác nhận GitLab runner
  chạy Node 24 trước khi chốt Phase A** — nếu không, index chuyển sang file format riêng.

**Config format — quyết định đã chốt:** mọi config do người viết dùng **JSONC** (JSON + comment),
parse bằng comment-stripper viết trong kernel (~60 dòng, có unit test). Không dùng YAML: Node
không có parser built-in, và vendoring một YAML parser đầy đủ là rủi ro không tương xứng.
Nếu team thấy JSONC khó ratify hơn YAML cho `glossary.jsonc`, đổi sang **một** dependency YAML
được pin — nhưng phải là ADR có ý thức, không phải trôi dạt.

### 4.2 Commands

| Command | Chức năng | Phase |
|---|---|---|
| `wos index build` | Build corpus index (SQLite) từ i18n files | A |
| `wos index build --bindings <f1> --bindings <f2>...` | Lặp `--bindings` để build một index hợp nhất nhiều sản phẩm trong một file SQLite; mỗi bindings đọc corpus riêng (đã sort locale/file/key), nối theo đúng thứ tự `--bindings` trên dòng lệnh, nên hai lần build cùng tham số cho ra cùng nội dung — cột `product` đã có sẵn từ Phase A phân biệt hàng nào của sản phẩm nào | F |
| `wos index query` | Query index: term frequency, cluster, drift | A |
| `wos index query --similar <text>` | Tìm string đã tồn tại gần giống — chống tạo trùng | A |
| `wos index report` | Báo cáo inconsistency để human ratify; từ chối chạy trên index đã merge nhiều sản phẩm (`meta.products`, xem dòng `index build --bindings <f1> --bindings <f2>...` trên) vì mọi bảng đều key theo `key` một mình — merge sẽ làm hai sản phẩm cùng key đè lên nhau và giấu mất finding thật; exit `2` | A |
| `wos index report --max-cluster-size` | Chặn cụm gần trùng phình quá ngưỡng ratify được (mặc định 8) | A |

**Mục exact-duplicate của `index report` (`corpus/exact-duplicate`, mức `warn`).** Cùng một
chuỗi khai dưới nhiều key trong cùng một locale. Không có canonical nào để chọn — hai chuỗi đã
giống hệt nhau — nên đây là gộp cơ học, không phải quyết định ratify, và nó đứng **trước** bảng
term variants trong báo cáo markdown vì làm nó không tốn phán đoán nào.

Mục này sinh ra sau khi chạy trên corpus thật đầu tiên: vòng gom cụm bỏ qua mọi nhóm có
`distinctTexts < 2` vì "không có gì để ratify", đúng với *quyết định* nhưng sai với *phát hiện* —
và nó giấu mất 17% số key của corpus đó.
| `wos glossary compile` | Compile chuỗi inheritance thành glossary phẳng đã resolve, kèm provenance | B |
| `wos glossary compile --bindings <f1> --bindings <f2>...` | Compile riêng glossary của từng sản phẩm rồi chạy `term/cross-product-drift` giữa chúng: cùng `id` term nhưng `canonical` khác nhau ở một locale thì bắn finding, nêu tên cả hai sản phẩm và cả hai canonical; severity đọc từ `lint.severity` của bindings đầu tiên trên dòng lệnh (mặc định `warn`); `--out` không dùng được ở chế độ này vì không rõ ghi glossary của sản phẩm nào — exit `2`. Luôn thông tin, không gate (§4.1) | F |
| `wos baseline write` | Ghi baseline từ findings hiện tại, khoá theo hash text | B |
| `wos baseline status --bindings <f> --baseline <f>` | Đếm entry theo rule, báo bao nhiêu entry stale (string đã bị xoá hoặc sửa, không còn khớp finding hiện tại); chỉ báo cáo, luôn exit 0 | E |
| `wos baseline write --prune --bindings <f> --baseline <f> --out <f>` | Đọc baseline ở `--baseline`, bỏ đúng các entry stale, ghi lại vào `--out`; không đọc lại findings để thêm entry mới — chỉ co lại, không bao giờ phình | E |
| `wos lint --bindings <f>` | Chạy toàn bộ linters trên strings/i18n files | B |
| `wos lint --baseline <f>` | Chỉ report vi phạm mới so với baseline | B |
| `wos lint --file <path>` | Lọc report còn đúng một file; lọc sau khi linter đã chạy trên toàn corpus, không lọc input, để rule cross-record (vd `i18n/missing-locale`) không mất finding | C |
| `wos context` | In context packet cho agent, có scope theo component_type/surface | C |
| `wos brief validate --bindings <f> --brief <f>` | Validate `copy-brief.json`: shape, component_type đã biết, locale nằm trong bindings, evidence_refs resolve được | D |
| `wos contract validate --bindings <f> --brief <f> --contract <f>` | Validate `copy-contract.json`: shape, `brief_id` khớp brief đã validate | D |
| `wos run start --bindings <f> --brief <f>` | Mở run directory mới, id sinh từ hash brief — kernel sở hữu vòng đời delivery | D |
| `wos run status --bindings <f> --run <id>` | Đọc `meta.json` của một run và kết quả `verifyManifest` — chỉ báo cáo, không gate | D |
| `wos run submit --run <id> --candidates <f>` | Agent nộp candidates; kernel validate shape + locale nằm trong contract + tối đa 3/locale, rồi ghi qua `writeOwned` — agent không tự ghi vào run directory | D |
| `wos run submit --run <id> --curator <f>` | Agent nộp curator findings; kernel validate shape + `status` hợp lệ, ghi qua `writeOwned` — kernel chỉ đếm `status`, không diễn giải nội dung | D |
| `wos lint --run <id> --brief <f>` | Chạy linter engine trên candidates đã nộp của một run (loại `i18n/missing-locale` — key theo-locale của candidate không mang nghĩa "cùng nội dung khác locale" mà rule đó giả định); ghi `lint/<n>.json` qua `writeOwned`, `n` đếm từ số file đã có trong `lint/` | D |
| `wos budget check --run <id> --brief <f> --contract <f>` | Tính truncation cho candidates đã nộp so với budget hiệu lực (nhỏ hơn giữa `contract.length_budget.chars_max` và `bindings.budgets[component_type]`), đếm code point trên text đã NFC; ghi `budget.json` qua `writeOwned`; từ chối ghi nếu run chưa có candidate nào | D |
| `wos delivery validate --run <id> --bindings <f> --brief <f> --contract <f>` | Emit verdict từ artefact trong run directory | D |
| `wos key check --bindings <f> --key <k> [--text <t>] [--index <f>]` | Validate key đề xuất theo `bindings.keyNaming.pattern`/`slugMaxWords`; nếu có `--text` và `--index` trỏ tới index đã build, báo string gần trùng đã tồn tại (dùng lại similarity code Phase A) để writer tái dùng key thay vì thêm từ đồng nghĩa. Không có `--index` thì phần similarity báo "unavailable", không throw | D |
| `wos mcp serve` | Mở stdio JSON-RPC server (Model Context Protocol), đọc newline-delimited JSON từ stdin, ghi response ra stdout; expose đúng 4 tool đọc theo §6 (`glossary_lookup`, `corpus_search`, `lint_text`, `context_packet`), mỗi tool gọi thẳng một hàm kernel đã có test riêng, không thêm workflow/verdict logic; JSON lỗi hay tool không tồn tại trả JSON-RPC error, không throw, tiến trình sống tiếp; không tool nào ghi ra đĩa | F |

Lưu ý `wos delivery validate` nhận **run id**, không nhận file JSON do agent nộp. Đây là hệ quả
trực tiếp của nguyên tắc 1.

### 4.3 Linters

Rule set tách theo locale (`style/vi/*`, `style/en/*`). **Không rule nào được viết trước khi có
fixture từ corpus thật** (Phase A cung cấp). Danh sách dưới là ứng viên, không phải cam kết.

**term-lint** (data: glossary đã compile)
- `term/forbidden-synonym` — dùng term bị cấm thay vì canonical
- `term/canonical-casing` — sai casing của canonical term
- `term/cross-product-drift` — cùng `id` glossary term nhưng `canonical` khác nhau ở một locale
  giữa các sản phẩm (Phase F, task F4, đã build). "Cùng concept" quyết định bởi `id`, không suy
  luận theo ngữ nghĩa. So sánh trực tiếp trên glossary đã compile của từng sản phẩm — **không**
  cần đọc unified SQLite index (index đó chỉ chứa `strings`/`tokens`, không chứa glossary); ghi
  chú "cần unified index" ở v1 là mô tả trước khi build, không còn đúng với cách rule chạy. Không
  nằm trong `REGISTRY` của `wos lint` vì không có một `RuleContext` đơn sản phẩm để chạy trên —
  gọi qua `wos glossary compile` lặp `--bindings` (§4.2)

**content-lint** (data: `knowledge/packs/*/banned-phrases.jsonc`, **không nằm trong `src/`**)
- `content/placeholder` — lorem ipsum, TODO, `xxx`, `[placeholder]`
- `content/banned-phrase` — khớp danh sách cấm từ data pack
- `content/vague-error` — error message không có action tiếp theo (heuristic, vào ở mức `warn`)

**length-lint**
- `length/over-budget` — vượt char budget theo component type (đọc từ `bindings.jsonc`)
- Budget mặc định: button 25 · tooltip 80 · push notification 120 · toast 90 (override per product)

**i18n-lint**
- `i18n/missing-variable` — placeholder `{count}` có ở locale này, mất ở locale kia
- `i18n/missing-locale` — key có EN nhưng thiếu VI (hoặc ngược lại)
- `i18n/expansion-ratio` — bản một locale dài hơn locale kia quá ngưỡng. **Ngưỡng theo
  component type, không phải hằng số toàn cục** — button chặt hơn body text nhiều. Giá trị
  khởi tạo lấy từ phân phối thật đo ở Phase A, không đặt tay
- `i18n/concatenation-trap` — string kết thúc lửng để nối chuỗi runtime (anti-pattern)
- **`placeholders.optionalIn` trong bindings** — khai tên placeholder (không kèm ngoặc) mà một
  locale được phép vắng dù locale khác có. Ca thúc đẩy: `{plural}`. Tiếng Anh chia số nhiều bằng
  nó, tiếng Việt không đánh dấu số nhiều, nên lần đầu `i18n/missing-variable` chạy trên corpus
  thật nó phát 8 finding mức `error` trên 8 chuỗi hoàn toàn đúng. Không hạ rule xuống `warn` —
  thiếu `{count}` vẫn là lỗi thật, ship ra một câu thủng. Ngôn ngữ nào chia số nhiều là tri thức
  domain nên nó nằm ở bindings, không nằm ở `src/`
- `i18n/duplicate-key` — cùng một key định nghĩa ở nhiều file cho cùng một locale. Không có
  trong danh sách gốc; phát sinh khi build Phase B vì glob nhiều file cho một locale khiến
  key trùng bị nuốt âm thầm theo kiểu last-wins

**style-lint**
- `style/en/sentence-case-button` — button EN phải sentence case
- `style/en/no-title-case` — heading không Title Case
- `style/en/punctuation-button` — button không kết thúc bằng dấu chấm. Đặt tên theo locale
  cụ thể chứ không phải `style/*/`: quy tắc dấu câu cuối nút là quy ước của tiếng Anh, và
  một rule id có wildcard thì không cấu hình severity riêng cho từng locale được
- `style/vi/no-word-by-word` — heuristic phát hiện dịch máy word-by-word. **Vào ở mức `warn`
  bắt buộc.** Danh sách calque nằm ở data pack, sinh từ corpus Phase A, và phải đo false
  positive rate trên corpus thật trước khi cân nhắc lên `error`

**Mỗi rule bắt buộc có:** ≥1 negative fixture (input sai phải fail) + ≥1 positive fixture
(input đúng phải pass) trong `tests/fixtures/<rule-id>/`.

### 4.4 Shapes (validator viết tay trong `src/delivery/`, không dùng JSON Schema)

**copy-brief.json** — product truth, do người/agent điền trước khi generate:

```jsonc
{
  "id": "brief-payment-timeout-001",
  "component_type": "error-message",
  "product": "product-a",
  "surface": "checkout / payment step",
  "product_truth": {
    "what_happened": "gateway timeout sau 30s",
    "user_state": "đã nhập thông tin thẻ, chưa bị charge",
    "recovery_path": "retry được ngay; đơn giữ 15 phút"
  },
  "locales": ["vi", "en"],
  "evidence_refs": ["ticket-4521", "writing/evidence/payment-timeout.md"]
}
```

**Đã bỏ `system_behavior_verified`.** Boolean tự khai không phải bằng chứng. Thay bằng:
`evidence_refs` phải không rỗng, và mỗi ref phải resolve được — hoặc là đường dẫn file tồn tại
trong repo, hoặc khớp pattern ticket khai trong `bindings.jsonc`. Kernel kiểm sự tồn tại, không
kiểm nội dung. Không resolve được → `brief validate` và `run start` từ chối với **exit 2**,
không mở run. Xem "Timing của `BLOCKED_BY_EVIDENCE`" ở §4.5 để biết vì sao đây không phải verdict.

**copy-contract.json** — sinh từ brief sau grounding:

```jsonc
{
  "brief_id": "brief-payment-timeout-001",
  "structure_contract": ["what_happened", "reassurance", "next_action"],
  "length_budget": { "chars_max": 160 },
  "tone": { "context": "error", "register": "calm-direct" },
  "glossary_version": "sha256:...",
  "locales": ["vi", "en"],
  "forbidden": ["..."]
}
```

Contract's own `glossary_version` là thông tin cho người đọc, kernel không đọc lại field này
lúc validate. Drift được kernel **tính lại** glossary hash lúc `delivery validate` và so với
`meta.json.glossaryHash` — giá trị kernel tự tính và ghim tại `run start`, trước khi agent
chạm vào run. Lệch → verdict fail với `contract/glossary-drift`. Ghim mà không đối chiếu thì
không phải ghim — đây là lỗi của v1; so với field agent tự khai lại đúng là lỗi đó.

### 4.5 Run directory — cơ chế chống verdict giả

Đây là thay đổi thiết kế quan trọng nhất của v2.

`wos run start --bindings <f> --brief <f>` tạo `.wos/run/<id>/` (gitignored) và trả run id.
**Run id sinh từ nội dung, không từ đồng hồ:** `sha256(brief bytes)` cắt còn 12 hex, thêm hậu
tố số `-1`, `-2`, … khi thư mục đó đã tồn tại. Đồng hồ sẽ phá determinism — bất biến "không
`Date.now()`" của repo này — và không có gì trong run cần thứ tự wall-clock. Vì lý do đó
`meta.json` không có trường thời điểm.

Từ lúc `run start`, mọi lệnh kernel chạy trong run đó **tự ghi artefact của nó vào đây qua
`writeOwned`** — hàm duy nhất được phép ghi vào `.wos/run/<id>/`, ghi file và cập nhật
`manifest.json` (danh sách sha256 của mọi file kernel đã ghi) trong cùng một lời gọi. Agent
không được ghi trực tiếp vào thư mục này. `verifyManifest` đọc lại `manifest.json` và so hash:
file đã đổi nội dung → `tampered`; file có trong thư mục nhưng không có trong `manifest.json`
→ `unknown`; file có trong `manifest.json` nhưng biến mất khỏi thư mục → `missing`. Bất kỳ
trường hợp nào trong ba trường hợp trên cũng khiến verdict fail.

**Đây là tamper-evidence, không phải tamper-proofing — nói rõ để không overclaim.** Khoảng hở
cấu trúc là có thật và không xoá được bằng cách nào khác: `manifest.json` không tự chứng thực
cho chính nó, vì nó không liệt được hash của mình vào mình.

**Khoảng hở này đã tái hiện được (Phase E–F review finding 1) — sửa một file rồi tính lại đúng
một hàng trong `manifest.json` để khớp là đủ.** Repro: mở run, nộp candidate vượt budget, chạy
`lint --run` và `budget check` (cả hai fail thật), rồi sửa `lint/000.json` thành `findings: []`
và mọi entry trong `budget.json` thành `overBudget: false`, tính lại sha256 của hai file đó, và
patch đúng hai hàng tương ứng trong `manifest.json`. Kết quả trước bản vá: `manifest/intact` báo
`ok`, `delivery validate` trả `QUALIFIED`, trong khi candidate vẫn vượt budget thật. Ba condition
`lint/covers-current-candidates` và `budget/covers-current-candidates` không chặn được đường này
vì chúng chỉ so sánh `candidatesHash` — hash của các file `candidates/*.json` — với manifest hiện
tại; chúng không hề đọc lại nội dung `lint/000.json`/`budget.json`, nên nội dung claim "sạch" của
hai file đó chưa từng bị đối chiếu ở đâu khác ngoài `manifest.json` — đúng khoảng hở đã nêu ở
trên: manifest tự chứng thực cho chính nó.

**Bản vá đóng đúng khoảng hở này, không đóng toàn bộ khoảng hở tự-chứng-thực.**
`writeManifest` giờ ghi thêm một sidecar `.wos/run/<id>.manifest.sha256` — sha256 của
`manifest.json`, đặt **ngoài** thư mục `manifest.json` mô tả (anh em của `.wos/run/<id>/`, không
phải con của nó) — nên nó nằm ngoài cả vùng `verifyManifest` quét cho `unknown`/`tampered` lẫn
vùng một agent có thể sửa chỉ bằng cách ghi vào run directory. `verifyManifest` coi sidecar thiếu
hoặc lệch hash là `manifest.json` bị `tampered`. Repro ở trên, chạy lại sau bản vá: patch
`manifest.json` mà không cập nhật sidecar (đúng những gì repro làm) → `manifest/intact` fail,
verdict không còn `QUALIFIED` (test tái hiện: `tests/delivery-verdict.test.ts`, "Phase E-F review
finding 1 repro"). Khoảng hở còn lại là khoảng hở gốc dịch sang sidecar: sidecar cũng không tự
chứng thực cho chính nó, nên một kẻ giả mạo sửa cả `manifest.json` lẫn sidecar cùng lúc, tự nhất
quán, trước khi bất kỳ ai chạy `verifyManifest`, vẫn qua được ở máy riêng không ai thấy. Đây
không phải suy luận: `tests/delivery-forgery.test.ts` dựng một run bẩn thật, sửa nhất quán cả
`lint/000.json`, `budget.json`, `manifest.json` **và** sidecar, rồi khẳng định verdict ra
`QUALIFIED`. Test đó cố ý khẳng định **giới hạn**, không phải khẳng định một lớp bảo vệ — nó là
dây bẫy: ngày nào ai đó đóng được khoảng hở, test sẽ đỏ, và đó là lúc xoá test cùng cập nhật mục
này, không phải lúc nới assertion. Nó tồn tại vì câu hỏi này từng được trả lời bằng tay ba lần
ra ba kết quả khác nhau trước khi có ai viết nó xuống. Lớp bù
cho khoảng hở còn lại đó không nằm trong kernel — CI đối chiếu hash trong trailer commit với
`manifest.json` đã commit (task E3, §3), một giá trị nằm ngoài payload agent kiểm soát trực tiếp
khi soạn commit. Xem lại quyết định này nếu một đường khai thác vượt qua cả sidecar lẫn trailer
xuất hiện.

**Lớp bù ở CI (Phase E, task E3) rộng hơn bản đầu, và giới hạn còn lại phải nói rõ.**
`ci/gitlab-wos-delivery.yml` không chỉ chạy lại `wos lint` — nó chạy lại **toàn bộ**
`wos delivery validate` trên run directory được commit vào MR (`writing/delivery/<id>/run/`,
xem mục 3), nên cả mười bốn condition ở bảng trên đều được CI tự tính lại, kể cả sáu condition
từng chỉ sống trong run directory (`budget/*`, `curator/*`, `lint/repair-rounds-within-cap`,
`candidates/all-contract-locales-present`). Câu "một run bị làm giả không mua được gì ở bước
sau" giờ đúng cho cả mười bốn condition, không chỉ nhóm lint — miễn là run directory CI thấy
đúng là run directory kernel đã ghi.

**Nhưng đây vẫn không phải tamper-proofing, và giới hạn đã đổi chỗ chứ chưa biến mất.** CI tính
lại verdict từ đúng bytes đã commit — nếu bytes đó đã bị làm giả một cách tự nhất quán (file,
`manifest.json`, sidecar, và trailer commit đều bị sửa khớp nhau) **trước khi** commit, CI tính
lại trên cùng input giả đó vẫn ra cùng verdict giả, vì kernel không có gì để so sánh ngoài chính
bytes nó nhận — đúng khoảng hở cấu trúc đã nêu ở trên, chỉ là bây giờ phải giả mạo xong rồi mới
commit thay vì tự phán ở máy
riêng không ai thấy. Cái CI thật sự thêm là hai việc khác: verdict không còn là điều một agent tự
báo cáo mà không ai tính lại, và toàn bộ run directory giờ nằm trong diff của MR để người review
đọc được — cả hai đều không tồn tại trước E3.

```
.wos/run/<id>/
├── manifest.json          # kernel ghi: sha256 của mọi file kernel đã ghi qua writeOwned
├── meta.json               # kernel ghi: run id, brief id/hash, contract hash, glossary hash, bindings hash
├── lint/000.json          # kernel ghi mỗi lần `wos lint` chạy trong run
├── lint/001.json
├── budget.json            # kernel tự tính truncation từ char budget + width table
├── candidates/            # agent ghi qua `wos run submit`, kernel hash lại
├── curator.json           # findings từ curator, nộp qua `wos run submit`
└── qualification-record.json  # kernel ghi lúc `wos delivery validate` — verdict
                                 # + từng condition + priorSessions (thông tin, không
                                 # gate); OUTPUT, không phải input, không command nào
                                 # đọc lại file này để quyết định gì
```

**Verdict rules (hard-coded trong kernel), tất cả suy ra từ artefact kernel sở hữu:**

Mỗi điều kiện có một **id ổn định** xuất hiện nguyên văn trong qualification record. Cột id là
hợp đồng với người đọc kết quả reject, và có test chặn lệch giữa bảng này với id kernel phát ra.

| Condition id | Điều kiện | Nguồn (ai sản xuất) |
|---|---|---|
| `manifest/intact` | Không file nào bị sửa, thiếu, hoặc lạ trong run dir | manifest — **kernel ghi và kiểm** |
| `brief/matches-run` | File `--brief` lúc validate đúng là brief đã mở run | `meta.json.briefHash` — **kernel ghim lúc `run start`** |
| `contract/matches-run` | File `--contract` đúng là contract đã ghim | `meta.json.contractHash` — **kernel ghim ở lần submit đầu** |
| `lint/latest-round-clean` | Vòng lint mới nhất không còn finding mức `error` | `lint/<n>.json` — **kernel ghi** |
| `lint/covers-current-candidates` | Báo cáo lint nói về đúng bytes candidate hiện tại | hash candidate nhúng trong báo cáo — **kernel tính** |
| `lint/repair-rounds-within-cap` | `repair_rounds ≤ 3` | đếm file trong `lint/` của **run này**, không tính run anh em — **kernel đếm** |
| `candidates/all-contract-locales-present` | Mọi locale bắt buộc đều có candidate | `meta.json.locales` (từ brief đã validate) — **kernel ghi**, không đọc `contract.locales` |
| `budget/checked-and-within-limit` | Truncation đã kiểm và không vượt | `budget.json` — **kernel tính** |
| `budget/covers-current-candidates` | Báo cáo budget nói về đúng bytes candidate hiện tại | hash candidate nhúng trong báo cáo — **kernel tính** |
| `glossary/no-drift` | Glossary chưa đổi kể từ `run start` | hash tính lại, so `meta.json.glossaryHash` — **kernel tính cả hai vế**, không đọc `contract.glossary_version` |
| `bindings/no-drift` | File `--bindings` (budgets, lint.severity) chưa đổi kể từ `run start` | `meta.json.bindingsHash` — **kernel ghim lúc `run start`** |
| `curator/reviewed` | Curator đã thật sự nộp review | `curator.json` tồn tại — **kernel kiểm** |
| `curator/all-resolved` | 0 finding còn `open` | `curator.json` — **curator nộp**, kernel chỉ đếm `status` |
| `brief/evidence-resolves` | Mọi `evidence_refs` vẫn resolve được | **kernel resolve** |

**Ba điều kiện dưới cùng của nhóm "matches-run" và "covers-current-candidates" tồn tại vì một
lý do cụ thể.** Bản đầu của Phase D chỉ chống việc *sửa* bằng chứng, không chống việc *thay*
thứ được chứng minh. Ba đường giả mạo lấy được `QUALIFIED` mà không đụng vào file nào: nộp bản
sạch rồi nộp đè bản bẩn sau khi đã lint, khai contract ít locale hơn brief, và tráo file
`--brief` lúc validate. Hash bảo vệ từng file, không bảo vệ mối liên hệ giữa file này với file
kia — đó mới là chỗ verdict sống.

Chỉ hai thứ đến từ ngoài kernel: candidates (text, không phải verdict input) và curator findings
(kernel chỉ đếm `status`, không diễn giải nội dung).

**Timing của `BLOCKED_BY_EVIDENCE`.** Brief có `evidence_refs` không resolve được bị từ chối
ngay ở `brief validate` và `run start` với **exit 2** — không có run nào được mở, nên không có
verdict nào để phát. `BLOCKED_BY_EVIDENCE` dành cho trường hợp evidence **biến mất sau khi run
đã mở**: lúc đó run tồn tại, và verdict là câu trả lời đúng.

**Repair loop:** mỗi vòng sửa **tất cả** finding, không phải "finding tệ nhất" như v1 — với 5
finding và cap 3 vòng thì cách của v1 không bao giờ hội tụ.

**Cap đếm theo phiên giao hàng (Phase E, task E1).** Bản Phase D cộng dồn `repair_rounds` theo
`briefId` qua mọi run anh em, để chặn việc `run start` lại nhằm reset bộ đếm. Hệ quả ngoài ý
muốn: nó cộng dồn **vĩnh viễn**. Đo thật — bốn lần chạy hoàn toàn trung thực trên cùng một
brief, mỗi lần đúng một vòng lint sạch: ba lần đầu `QUALIFIED`, lần thứ tư `DRAFT_WITH_CONCERNS`
vì `rounds=4` cộng dồn. Một brief từng được làm bốn lần thì không bao giờ đạt được nữa, kể cả
khi copy hoàn hảo — tệ hơn chính lỗ hổng mà bản cộng dồn định chặn, vì mở lại run bằng
`run start` tạo ra một run trung thực mới, không giả mạo gì cả.

Cap hiện chỉ đếm file trong `lint/` của **run đang được validate**, không cộng dồn qua run anh
em. Một run có "anh em" từng cháy cap của chính nó (bốn vòng lint trong một run) vẫn qualify
bình thường nếu chính nó chỉ có một vòng sạch. Số phiên giao hàng trước đó (run anh em cùng
`briefId`, không tính chính run này) vẫn được tính và ghi vào `qualification-record.json` ở
trường `priorSessions` — **thông tin cho người review, không phải điều kiện chặn verdict**. Một
brief từng làm bốn lần trong một năm không phải là thứ cap này sinh ra để chặn; một agent lặp
vô hạn trong một lần giao hàng mới là.

### 4.6 Baseline ratchet

`wos lint --baseline writing/lint-baseline.json` chỉ report vi phạm **không có** trong baseline.
Baseline lưu `{ rule_id, file, key, hash_of_text }` — đổi text thì vi phạm thành mới và bị bắt,
nên không thể dùng baseline để giấu thay đổi.

Lệnh có sẵn từ Phase B nhưng **sản phẩm mới không dùng** (corpus sạch, gate ở `error` ngay).
Baseline chỉ bật khi rollout sang sản phẩm cũ ở Phase E.

**Ratchet, không phải amnesty vĩnh viễn (Phase E).** Một baseline chỉ phình mà không bao giờ co
là amnesty đội lốt ratchet. Một entry là **stale** khi không còn finding nào hôm nay khớp với nó
— vì string bị xoá (rule không còn bắn cho file/key đó nữa) hoặc text đã đổi (chính hash key đã
làm identity đổi, theo định nghĩa ở trên). `wos baseline status --bindings <f> --baseline <f>`
đếm entry theo rule và đếm bao nhiêu stale; thuần báo cáo, exit `0` khi baseline đọc được, exit
`2` khi file baseline không đọc được hoặc sai định dạng (named lỗi kèm path), **không bao giờ**
exit `1`. `wos baseline write --prune` đọc baseline ở `--baseline`, lọc bỏ đúng các entry stale,
ghi kết quả vào `--out` — lọc trên entry đã có, không sinh lại từ finding hiện tại, nên prune chỉ
co lại chứ không bao giờ vô tình nạp thêm một vi phạm baseline chưa từng thấy (đó là việc của
`wos baseline write` không `--prune`). Prune trên một baseline đã sạch (không entry nào stale) là
no-op: file ghi ra byte-identical với file đọc vào.

### 4.7 Bất biến rút ra khi build Phase A

Bốn thứ dưới đây không suy ra được từ thiết kế trên giấy, chỉ lộ ra khi code chạy thật.
Mọi phase sau phải giữ, và mỗi cái đã có test chặn.

**Text lưu vào index phải chuẩn hoá NFC, và `char_len` đếm code point.** Tokenizer chuẩn hoá
NFC; nếu cột text không chuẩn hoá thì cùng một chuỗi tiếng Việt đo ra 25 hay 29 ký tự tuỳ dạng
chuẩn hoá của file nguồn — đủ để lật kết quả over-budget. Công cụ export i18n thật có thay đổi
dạng chuẩn hoá, nên đây không phải giả định lý thuyết.

**DDL nằm trong cùng transaction với insert.** `DROP TABLE` ngoài transaction commit ngay, nên
một lần build hỏng giữa chừng xoá sạch index đang chạy được thay vì để nguyên bản cũ.

**`component_type` resolve theo độ cụ thể của pattern, không theo tên component.** Trước đó
pattern bắt-tất-cả có tên sắp xếp sớm hơn sẽ thắng pattern khớp chính xác, dẫn tới tra nhầm
budget mà không báo lỗi.

**Gom cụm gần trùng lan truyền bắc cầu.** A giống B, B giống C thì A và C vào chung cụm dù
không giống nhau. Đo trên 10.050 chuỗi tổng hợp: recall cặp gần trùng 50/50 nhưng cụm lớn nhất
75 phần tử — đúng thuật toán, vô dụng với người ratify. `--max-cluster-size` tách cụm quá lớn
sang mục riêng, không vứt, kèm hướng dẫn nâng `--threshold` để cắt chuỗi bắc cầu.

---

## 5. Artifact 2 — Claude Code plugin

### 5.1 Cấu trúc

```
plugin/
├── .claude-plugin/
│   └── plugin.json              # CHỈ file này ở đây — gotcha số 1
├── commands/
│   ├── copy-generate.md         # Phase D — orchestrates mục 8 end to end
│   ├── copy-learn.md
│   └── copy-why.md              # Phase F, task F2 — đọc glossary provenance + memory ledger
├── agents/
│   ├── copy-writer.md
│   └── copy-curator.md
├── skills/
│   ├── copy-patterns/
│   │   ├── SKILL.md
│   │   └── references/          # error.md, empty-state.md, cta.md, confirmation-dialog.md
│   ├── style-vi/SKILL.md
│   └── style-en/SKILL.md        # domain-<pack>/SKILL.md: chưa có pack nào để đóng gói
├── hooks/
│   └── hooks.json
├── scripts/
│   └── lint-if-i18n.sh          # gotcha 4 giả định thư mục này tồn tại
└── README.md

.claude-plugin/                  # ở GỐC REPO, không phải trong marketplace/
└── marketplace.json
```

Cây trên là **trạng thái thật sau Phase F, task F2**, không phải dự định. Các chỗ lệch so với
bản phác v1 đều có lý do: `copy-audit.md` còn thiếu vì task F3 (tổng hợp lint/drift/baseline
slack, khác câu hỏi "tại sao chữ này" của F2) chưa build — hoãn có chủ đích, không phải bị bỏ
sót; `copy-why.md` đã build ở task F2, đọc read-only cả glossary provenance
(`wos glossary compile`) lẫn decision ledger (`writing/memory.jsonl`, mục 7.1, ghi bởi
`wos delivery validate` từ task F1) — không có lệnh kernel nào lộ ledger ra ngoài nên command
này tự đọc file JSONL trực tiếp; `domain-<pack>` chưa có pack domain nào để đóng gói;
`dialog.md` đổi tên thành `confirmation-dialog.md` cho khớp component type trong
`componentMap`; và `scripts/` vốn bị sót dù gotcha 4 đã giả định nó tồn tại.

**Gotchas đã xác nhận từ docs (không được quên):**

1. Chỉ `plugin.json` nằm trong `.claude-plugin/`; mọi component directory ở plugin root.
   Đặt nhầm → plugin load nhưng components biến mất, **không có error**.
2. `CLAUDE.md` ở plugin root KHÔNG được load làm context — instructions muốn vào context
   phải nằm trong skill.
3. `commands/` là format legacy; skill cũng invoke được bằng `/skill-name`.
4. Đường dẫn script trong plugin dùng `${CLAUDE_PLUGIN_ROOT}` để portable.
5. Plugin agents không hỗ trợ `hooks`, `mcpServers`, `permissionMode` trong frontmatter
   (security). Dùng `disallowedTools`.

**Gotcha 8, phát hiện 2026-08-21 khi cài plugin lên máy thật lần đầu:**

8. **Plugin nào ship code ESM phải có `package.json` riêng khai `"type": "module"`.**
   Node chỉ đoán ESM từ cú pháp khi KHÔNG tìm thấy `package.json` nào ở trên. Có một cái
   rồi thì trường `type` của nó quyết định. Claude Code cài plugin vào
   `~/.claude/plugins/cache/…`, mà `~/.claude/package.json` khai `"type": "commonjs"` —
   nên manifest gần nhất phía trên plugin nói CommonJS và kernel chết ngay dòng `import`
   đầu tiên.

   Lớp lỗi này giống hệt gotcha 7: chỉ lộ ra ở **bước cài trên máy thật**, bước duy nhất
   chưa có cổng. Chạy `plugin/bin/cli.js` từ trong repo thì luôn xanh, vì `package.json`
   gốc repo tình cờ khai `"type": "module"`; copy sang `/tmp` cũng xanh, vì ở đó không có
   `package.json` tổ tiên nên Node quay về tự đoán. Hai cách kiểm sẵn có đều nói "được".

   Có test tái hiện: dựng đúng layout cài đặt (một `package.json` CommonJS ở trên, plugin
   ở dưới), chạy `cli.js`, và đòi ra được envelope của kernel chứ không phải lỗi load ES
   module. Đã chứng minh đỏ trước khi vá.

**Hai gotcha bổ sung, phát hiện khi đối chiếu docs thật lúc build Phase C:**

6. `plugin.json` và `marketplace.json` được Claude Code parse là **JSON nghiêm ngặt**, không
   phải JSONC như quy ước §4.1 của kernel. Thêm một dòng `//` vào hai file này không ra lỗi
   lint mà làm plugin không load được — im lặng, đúng kiểu gotcha 1. Có test chặn phản xạ
   thêm comment vào đây.
7. **`marketplace.json` phải nằm ở `.claude-plugin/marketplace.json` ngay GỐC REPO.**
   `/plugin marketplace add <git-url>` clone repo rồi tìm đúng đường dẫn đó ở đỉnh bản clone.
   Đặt nó trong một thư mục con (`marketplace/.claude-plugin/…`) thì không tìm thấy gì cả và
   lệnh add hỏng thẳng. Repo này từng đặt sai như vậy từ Phase C tới 2026-08-19 mà không test
   nào bắt được — vì bước duy nhất phát hiện ra nó là cài trên máy thứ hai, đúng cái hạng mục
   DoD chưa ai chạy. Bài học chung: gotcha nào chỉ lộ ra ở bước chưa có cổng thì phải coi là
   **chưa được kiểm chứng**, đừng coi là đã đúng vì suite xanh.

   Hệ quả tốt: marketplace root giờ là gốc repo, nên `plugin/` nằm bên trong nó và nguồn plugin
   dùng được đường dẫn tương đối `./plugin` (bắt đầu bằng `./`, không `../` — hợp lệ). Không
   cần `git-subdir` nữa; `git-subdir` chỉ dành cho trường hợp plugin nằm NGOÀI marketplace root,
   và nó bắt Claude Code clone lại chính repo đó lần thứ hai để với tới một thư mục con của
   chính mình.

**Đã đối chiếu ngày 2026-08-13** với https://code.claude.com/docs/en/plugins-reference và
https://code.claude.com/docs/en/plugin-marketplaces: cả năm gotcha 1–5 còn nguyên giá trị,
nguyên văn. Mỗi phase chạm plugin phải đối chiếu lại trước khi implement — spec plugin/hooks
còn tiến hóa — và **ghi kết quả đối chiếu vào mục này**, không để nó nằm trong transcript của
một lần chạy rồi mất.

*Repo đã có remote thật `https://github.com/vophitruonganh/writing-os.git` và hiện là **public**,
nên `/plugin marketplace add` chạy được mà không cần xác thực. Sau khi manifest chuyển lên gốc
repo (2026-08-19), entry plugin dùng nguồn tương đối `./plugin` nên trong `marketplace.json`
không còn URL nào phải bảo trì khi repo đổi chỗ.*

*Lưu ý chưa giải quyết: hai template trong `ci/` dùng `include: project:` của GitLab CI, chỉ hoạt
động khi repo template nằm trên cùng một instance GitLab với repo sản phẩm. Kernel giờ ở GitHub,
nên đường dẫn `include` đó chưa dùng được như đang viết. Cách nào cũng được — mirror repo sang
GitLab, hay đổi template sang `include: remote:` — nhưng phải chọn trước khi bật cổng CI thật.*

### 5.2 Agents

**`agents/copy-curator.md`**

```markdown
---
name: copy-curator
description: Chấm copy candidates độc lập theo contract và evidence. Invoke sau khi
  copy-writer có candidates đã pass static lint. Không bao giờ tự sửa copy.
model: sonnet
disallowedTools: Write, Edit
---

Bạn là curator độc lập cho UI copy. Nhiệm vụ duy nhất: đánh giá candidates
theo copy-contract.json và trả findings có evidence.

Quy trình:
1. Chạy `wos context --run <id>` để load context packet (bắt buộc, action đầu tiên)
2. Đọc contract + candidates + lint report + budget report từ run directory
3. Với mỗi candidate, kiểm tra: structure contract đủ phần chưa · tone khớp
   context chưa · bản VI có phải bản viết tự nhiên hay dịch word-by-word ·
   claim nào không khớp product_truth trong brief
4. Nộp findings bằng `wos run submit --curator`, mỗi finding có: candidate_id,
   severity, evidence, đề xuất hướng sửa (KHÔNG viết lại text — đó là việc của writer)

Bạn không có quyền Write/Edit. Nếu được yêu cầu sửa text, từ chối và trả finding.
```

**`agents/copy-writer.md`** — action đầu là `wos context`, chỉ generate theo contract, mỗi locale
viết độc lập (không dịch từ locale khác), tối đa 3 candidates per locale, nộp qua `wos run submit`.

**`wos context` phải có scope.** Đổ nguyên glossary + soul + tone matrix của 4 sản phẩm vào
context agent mỗi lần gọi là không khả thi về token. Context packet lọc theo `component_type`
và `surface` lấy từ contract; term không liên quan không vào packet.

### 5.3 Hooks

```json
{
  "hooks": {
    "PostToolUse": [
      {
        "matcher": "Edit|Write",
        "hooks": [
          {
            "type": "command",
            "command": "${CLAUDE_PLUGIN_ROOT}/scripts/lint-if-i18n.sh"
          }
        ]
      }
    ]
  }
}
```

`lint-if-i18n.sh`: đọc JSON từ stdin, nếu `tool_input.file_path` khớp glob i18n (từ
`writing/bindings.jsonc` của repo hiện tại) thì chạy `wos lint <file>` và trả findings về
context. **Exit 0 kể cả khi có finding** — đây là cảnh báo, không phải cổng. Cổng ở CI.

### 5.4 Distribution

Private marketplace: repo Git trên GitLab self-hosted chứa `.claude-plugin/marketplace.json`
liệt kê plugin; team add bằng `/plugin marketplace add <git-url>`.

---

## 6. Artifact 3 — MCP server (Phase F, task F5, đã build)

Wrapper mỏng trên kernel + corpus index, cho surface ngoài Claude Code. Tools expose:
`glossary_lookup`, `corpus_search`, `lint_text`, `context_packet`.
**Không** đưa workflow/verdict logic vào MCP — nó chỉ là transport khác của kernel.

**Đã build (`src/mcp/server.ts`, chạy qua `wos mcp serve`, §4.2).** Giao thức JSON-RPC 2.0
qua `node:readline` trên stdin/stdout, newline-delimited (khung truyền của MCP stdio transport,
không cần header `Content-Length`, không cần dependency) — đúng ràng buộc zero runtime
dependencies. Hỗ trợ `initialize`, `ping`, `tools/list`, `tools/call`. Tuân JSON-RPC 2.0 §4.1: một
Notification (request không có field `id`) không bao giờ nhận response, kể cả khi method không
tồn tại — client MCP thật luôn gửi `notifications/initialized` ngay sau `initialize`, và trả lỗi
cho request đó bị SDK MCP chính thức coi là transport error. Mỗi trong 4 tool là một lệnh gọi
thẳng vào hàm kernel đã có test riêng, không phát minh logic mới trong file MCP:

- `glossary_lookup` — gọi `compileGlossary`; tra theo `id` (khớp tuyệt đối) hoặc theo `text`
  (khớp tuyệt đối trên mọi `canonical.<locale>`, cùng cách plugin/commands/copy-why.md hướng
  dẫn người làm tay ở bước 2) — không suy đoán concept theo ngữ nghĩa (nguyên tắc 2)
- `corpus_search` — gọi `queryTerm`/`querySimilar` (`mode: "term"` mặc định, `"similar"` nhận
  thêm `threshold`); index mở qua `openDbReadOnly` (`index/schema.ts`) — `readOnly: true` khiến
  `node:sqlite` từ chối thay vì tạo file khi `db` chưa tồn tại, nên một path client tự chọn không
  bao giờ tạo ra file mới trên đĩa; đóng lại trong `finally` ngay trong `index/query.ts` đã có sẵn,
  không lệnh nào ghi vào index
- `lint_text` — gọi `lintAdhocText` (`src/lint/run.ts`, hàm mới, entry-point lint thứ ba bên
  cạnh corpus-mode và run-mode): chạy rule engine trên đúng một string ad hoc, không đọc corpus,
  không có run directory, không `writeOwned`. Dùng lại `RUN_RULES` (loại `i18n/missing-locale`)
  vì lý do y hệt run-mode: một string đơn lẻ không có locale khác để so
- `context_packet` — gọi thẳng `buildContextPacket`, cùng hàm `wos context` dùng

Lỗi tool không tồn tại, tham số sai, hay JSON không parse được đều trả về JSON-RPC error object
(`fail(id, code, message)`), **không bao giờ throw ra ngoài** — server sống tiếp để trả lời dòng
kế tiếp, kể cả sau một dòng stdin hỏng (test bằng subprocess thật, không chỉ unit test hàm
thuần). Không tool nào có đường ghi đĩa: cả 4 chỉ đọc file/bindings/index, không hàm nào trong
đường gọi của chúng chạm `writeOwned` hay `fs.writeFileSync`.

---

## 7. Data stores

### 7.1 Project store (trong mỗi repo sản phẩm)

```
<product-repo>/writing/
├── glossary.jsonc       # compiled từ: factory defaults → studio → domain pack → product
├── soul.md              # voice charter: Never / Always / Voice — status: draft|ratified
├── tone-matrix.jsonc    # context (error/success/onboarding/...) × register
├── bindings.jsonc       # i18n paths, locales, component-type → key-pattern, budgets, key naming
├── lint-baseline.json   # chỉ tồn tại ở repo brownfield (Phase E)
├── memory.jsonl         # decision ledger cho /copy-why
└── evidence/            # tickets, A/B results, research — có provenance
```

**`bindings.jsonc` mẫu:**

```jsonc
{
  "locales": ["vi", "en"],
  "i18n": [
    { "path": "src/locales/{locale}/*.json", "format": "flat-json" }
  ],
  "component_map": {
    "error-message": "errors.*",
    "cta": "*.cta.*"
  },
  "budgets": { "button": 25, "toast": 90 },
  "keyNaming": {
    "pattern": "<domain>.<component>.<slug>",
    "slugMaxWords": 4
  },
  "evidence_ref_patterns": ["^ticket-\\d+$", "^writing/evidence/.+\\.md$"]
}
```

**`memory.jsonl` — decision ledger (Phase F, task F1, shipped).** `wos delivery validate` là writer
duy nhất: mỗi lần lệnh chạy tới một verdict cuối cùng (`QUALIFIED` lẫn hai verdict reject), kernel
append đúng một dòng JSON vào ledger — bản thân ledger chỉ nhớ thành công thì không trả lời được
"tại sao bị reject" cho `/copy-why` (F2). Đường dẫn đọc từ field `ledger` trong `bindings.jsonc`,
tính tương đối `root` (giống `soul`/`toneMatrix`) — giá trị quy ước là `"writing/memory.jsonl"`,
khớp cây thư mục ở trên. Field vắng mặt (`null`, mặc định) nghĩa là sản phẩm chưa bật ledger:
không ghi gì, không lỗi — cùng hợp đồng "vắng = chưa cấu hình" như `soul`/`content.pack`. Receipt
gồm `briefId`, `runId`, `verdict`, `glossaryHash`, `locales`, `failedConditions` (chỉ id, không
kèm `detail`), `priorSessions`. **Không có trường thời điểm** — thứ tự trong file chính là thứ tự,
đúng bất biến "không `Date.now()`" đã áp cho run id (§4.5). Ghi qua `appendFileSync`, không qua
`writeOwned`, vì ledger sống ở `writing/`, ngoài phạm vi `.wos/run/<id>/` mà `writeOwned` sở hữu —
đây là choke point tương đương của riêng ledger (`src/delivery/ledger.ts`), append-only, không bao
giờ rewrite dòng đã ghi. Một dòng hỏng (không parse được JSON) khiến reader ném lỗi kèm số dòng,
không âm thầm bỏ qua — một ledger không đáng tin từng phần thì không đáng tin.

`key_naming` (field thực tế trong `bindings.jsonc` là `keyNaming`, cùng camelCase với
`componentMap`/`evidenceRefPatterns` đã build ở Phase A/B — ví dụ trên giữ nguyên phần chưa
build để không lẫn với những gì Phase D thực sự đọc) là mục v1 thiếu: Phase D cần sinh key
i18n mới, phải có quy ước đặt tên + kiểm trùng, nếu không mỗi agent đặt một kiểu. `wos key
check` (§4.2) đọc `keyNaming.pattern`/`keyNaming.slugMaxWords`; `null` khi chưa cấu hình.

Inheritance khi compile glossary: xung đột resolve theo thứ tự product > domain pack >
studio > factory, và ghi lại nguồn của từng entry (cho `/copy-why`).

### 7.2 Corpus index — nhà của cross-product drift

v1 gọi cross-product consistency là giá trị lớn nhất nhưng không nói index hợp nhất sống ở đâu.
Chốt: **index không sống trong repo sản phẩm.** Một repo riêng `writing-corpus` trên GitLab,
có scheduled job kéo i18n files của cả 4 sản phẩm và build lại index hằng đêm. Kernel đọc index
qua `--index <path>`; mặc định dùng index local của repo hiện tại nếu không truyền cờ.

Hệ quả: index là stateful component phải maintain (ADR 3 đã chấp nhận trade-off này).
Index không tự động refresh thì mọi kết luận drift là stale — job phải có alert khi fail.

**Cập nhật Phase F (task F4, đã build):** `wos index build` lặp `--bindings` (§4.2) là phần
kernel-side của "index hợp nhất" — build một SQLite chứa `strings`/`tokens` của nhiều sản phẩm
cùng lúc, cột `product` đã có sẵn phân biệt hàng nào của ai, deterministic theo đúng thứ tự
`--bindings` trên dòng lệnh. Repo `writing-corpus` riêng + scheduled job kéo i18n hằng đêm ở trên
**vẫn chưa build** — cần pilot repo thật, nằm trong danh sách "Still blocked" của Phase E-F. Chạy
`wos index build` lặp `--bindings` tay là cách dùng được ngay trong lúc chờ.

Tên mục này ("nhà của cross-product drift") không còn đúng nghĩa đen: `term/cross-product-drift`
(§4.3) so sánh trực tiếp glossary đã compile của từng sản phẩm, không đọc bảng nào của index hợp
nhất — index này chỉ có `strings`/`tokens`/`meta`, không có cột glossary. Giữ mục này vì index
hợp nhất vẫn là hạ tầng đúng cho các việc cross-product khác (near-duplicate liên sản phẩm, ví
dụ), chỉ riêng term drift thì không cần nó.

---

## 8. Delivery pipeline (runtime flow của /copy-generate, Phase D)

```
raw request
  → wos run start                    # kernel mở run directory, giữ vòng đời
  → copy-brief.json  →  wos brief validate
                                     # evidence_refs không resolve → exit 2, không mở run
  → wos context --component-type <t> --surface <s>   # scope lấy từ brief, không phải run id
  → copy-contract.json  →  wos contract validate
  → @copy-writer  →  wos run submit --candidates    # mỗi locale viết độc lập
  → wos lint --run <id>              # kernel ghi lint/<n>.json; fail → repair TẤT CẢ finding
  → wos budget check --run <id>      # kernel tự tính truncation, ghi budget.json
  → @copy-curator  →  wos run submit --curator
  → wos delivery validate <id>       # kernel emit verdict CHỈ từ artefact nó sở hữu
                                     # cùng lệnh này append receipt vào memory.jsonl nếu
                                     # bindings có cấu hình `ledger` (Phase F, task F1,
                                     # mục 7.1) — cả verdict QUALIFIED lẫn hai verdict
                                     # reject đều ghi, không chỉ nhánh thành công
  → QUALIFIED → ghi i18n files → hook cảnh báo → MR → CI chặn
```

---

## 9. Roadmap — làm việc theo phase với session code

> Quy tắc chung mọi phase: TypeScript strict · mỗi lint rule có positive + negative fixture ·
> không thêm runtime dependency vào kernel · JSON envelope + exit codes như 4.1 · rule heuristic
> vào ở mức `warn`.

### Phase A — Corpus intelligence (read-only, trên sản phẩm CŨ)

Không schema, không verdict, không plugin. Chỉ đọc.

- `wos index build` (SQLite qua `node:sqlite`, chưa cần embedding)
- `wos index query` + `--similar` (chống tạo string trùng — giá trị lớn nhất với 100+ service)
- `wos index report`: top term drift, thiếu locale, phân phối độ dài theo component,
  danh sách calque ứng viên
- String-store adapter: flat/nested JSON (YAML/ARB để phase sau)

**DoD:** chạy trên ≥1 sản phẩm cũ thật → ra báo cáo mà PO/UX ratify được trong **một buổi**,
không phải một tuần. Ngưỡng `expansion-ratio` và danh sách calque khởi tạo lấy từ báo cáo này.

**Rủi ro chính:** nếu báo cáo quá dài để ratify trong một buổi thì Phase A chưa xong — cắt
nhỏ output, không cắt nhỏ tiêu chuẩn.

### Phase B — Glossary + lint core (gate trên sản phẩm MỚI)

- `wos glossary compile` với inheritance chain + provenance per entry
- Linters: chỉ những rule có fixture từ corpus Phase A. Mỗi rule khai `severity` trong config
- `wos lint --baseline` (lệnh có sẵn nhưng sản phẩm mới không dùng)

**DoD:** sản phẩm mới có job `wos lint` xanh ở mức `error`; thêm một string vi phạm → đỏ,
finding đọc được. Sản phẩm cũ chưa bị gate.

### Phase C — Plugin skeleton + `/copy-learn`

- `plugin.json` · 2 agents (writer/curator với `disallowedTools`) · skill `copy-patterns` với
  4 pattern đầu (error, empty-state, cta, confirmation-dialog) · skills `style-vi`, `style-en`
- `wos context` với scope theo component_type/surface
- Command `copy-learn.md` gói lại workflow Phase A thành thao tác agent
- Hook PostToolUse ở chế độ cảnh báo
- Private marketplace repo trên GitLab

**DoD:** cài plugin từ marketplace vào một máy dev khác, sửa một i18n file có lỗi terminology
→ hook báo finding trong context (không block).

### Phase D — Contract + verdict + `/copy-generate`

Bây giờ mới xây validator, vì đã có brief thật từ Phase C để thiết kế quanh.

- 3 validator viết tay trong `src/delivery/` (không phải JSON Schema — xem mục 4.4) +
  `wos brief|contract validate`
- Run directory (mục 4.5): `wos run start|submit|status`, `wos budget check`
- `wos delivery validate <run-id>` — verdict chỉ từ artefact kernel sở hữu
- Command `copy-generate.md` orchestrate flow mục 8, repair loop cap 3, sửa tất cả finding mỗi vòng
- Quy ước sinh key i18n mới + kiểm trùng (dùng `index query --similar`)

**DoD:** `wos delivery validate` reject được các fixture false-QUALIFIED: thiếu evidence ·
thiếu locale · `repair_rounds > 3` · glossary drift · **agent cố ghi tay vào run directory**.
Một request thật đi từ brief → QUALIFIED → MR. Một brief thiếu evidence bị chặn ở `run start`
với exit 2; evidence biến mất **sau khi** run đã mở thì ra `BLOCKED_BY_EVIDENCE`.

### Phase E — Brownfield rollout (bật gate trên sản phẩm CŨ)

- `wos baseline write` trên từng sản phẩm cũ
- CI job với `--baseline`, chỉ fail trên vi phạm mới
- Ratchet: định kỳ giảm baseline, không để nó phình

**DoD:** một MR trên sản phẩm cũ chứa string vi phạm rule bị CI fail; MR không chạm string cũ
vẫn xanh dù baseline còn hàng nghìn dòng.

### Phase F — Cross-product + MCP

- `wos index build` lặp `--bindings` build index hợp nhất nhiều sản phẩm trong một SQLite
  (task F4, đã build trên fixture: `tests/fixtures/newproduct` + `tests/fixtures/product-b`)
- `term/cross-product-drift` (task F4, đã build) so sánh glossary đã compile của từng sản phẩm
  qua `wos glossary compile` lặp `--bindings`, không cần index hợp nhất ở trên (§7.2 giải thích
  vì sao) — vẫn còn nợ: chưa chạy trên 4 sản phẩm thật, chỉ 2 fixture
- Repo `writing-corpus` + scheduled job build unified index hằng đêm — **chưa build**, cần pilot
  repo thật (§7.2, "Still blocked")
- MCP server (task F5, đã build): `wos mcp serve` expose 4 tool đọc của mục 6 qua JSON-RPC
  stdio, zero dependency, không tool nào ghi đĩa — vẫn optional theo nghĩa không sản phẩm nào bắt
  buộc phải dùng nó, nhưng phần build đã xong
- Optional, vẫn chưa build: embedding index local

**DoD:** báo cáo drift cross-product đầu tiên trên dữ liệu thật — chưa đạt, mới có trên fixture.

---

## 10. ADRs đã chốt

| # | Quyết định | Trade-off chấp nhận |
|---|---|---|
| 1 | i18n files là source of truth, không build CMS/TMS | Non-tech writer thao tác qua agent/MR, không edit trực tiếp |
| 2 | Kernel domain-agnostic, domain = data pack, enforce bằng test cấm literal ngôn ngữ tự nhiên trong `src/` | Mọi domain logic phải diễn đạt được thành data + lint rule |
| 3 | Corpus index là first-class, sống ở repo riêng với job build hằng đêm | Thêm một stateful component cần maintain và cần alert khi job fail |
| 4 | Writer/Curator tách ở agent + verdict tách ở kernel (2 lớp độc lập) | Pipeline dài hơn, tốn token hơn single-agent |
| 5 | VI/EN là dimension gốc của contract | Không có shortcut "viết EN rồi dịch" |
| 6 | Plugin là distribution unit chính; kernel npm riêng; MCP là wrapper phase cuối | Workflow layer gắn với Claude Code; bù bằng kernel + MCP trung lập |
| 7 | Kernel sở hữu run directory; verdict chỉ đọc artefact kernel tự ghi | Pipeline có state trên đĩa, agent phải nộp qua CLI thay vì ghi file |
| 8 | Cổng chặn duy nhất là CI; hook local chỉ cảnh báo | Lỗi lọt tới MR mới bị bắt, đổi lấy việc không ai tắt plugin |
| 9 | Sản phẩm mới gate `error` không baseline; sản phẩm cũ gate qua baseline ratchet | Hai chế độ cấu hình cùng tồn tại, phải test cả hai |
| 10 | Config JSONC, không YAML, để giữ zero runtime deps | JSONC kém quen thuộc hơn YAML với PO/UX; đổi được nhưng phải là ADR mới |

---

## 11. Rủi ro & open questions

- **Deterministic gates chỉ là floor, không phải ceiling.** Linters bắt được tầng mechanics
  (~40–60% failure classes); clarity/tone vẫn cần curator + human. Không overclaim trong docs nội bộ.
- **Chi phí thật nằm ở ratification, không phải code.** Phase A phải ra output ratify được
  theo buổi. Nếu không, mọi phase sau đứng trên glossary chưa chốt.
- **`style/vi/no-word-by-word` là rule rủi ro nhất.** Bắt buộc `warn`, phải đo false positive
  trên corpus thật trước khi cân nhắc `error`. Rule này sai một lần là mất niềm tin của team viết.
- **Gom cụm gần trùng chỉ bắt được cách diễn đạt lại, không bắt được từ đồng nghĩa.**
  `Sign out` và `Log out` chỉ đạt điểm tương đồng 0.33 nên không bao giờ vào chung cụm. Đây là
  giới hạn cố hữu của so sánh trên tập token, và chính là lý do Phase B cần glossary do người
  ratify chứ không thể suy hết từ corpus.
- **Node 24 trên GitLab runner chưa xác nhận.** `node:sqlite` cần Node 24. Phải kiểm trước
  khi bắt đầu Phase A; nếu runner cũ hơn, đổi index sang format tự quản lý hoặc nâng runner.
- **Hooks/marketplace spec của Claude Code còn tiến hóa** — mỗi phase chạm plugin phải đối
  chiếu https://code.claude.com/docs/en/plugins-reference trước khi implement.
- **Open:** context evidence bằng screenshot thật (headless render) làm ở phase nào? Tạm để
  sau Phase D, chỉ khi char-budget check tỏ ra không đủ.
- **Open:** sản phẩm nào là pilot cho Phase A (cũ) và Phase B (mới)? Cần đường dẫn repo cụ thể.

---

## 12. Tham khảo

- design-os (reference pattern): https://github.com/jangtrinh/design-os
- Claude Code plugins reference: https://code.claude.com/docs/en/plugins-reference
- Claude Code docs map: https://docs.claude.com/en/docs/claude-code/overview
- Agent SDK plugins (programmatic loading): https://platform.claude.com/docs/en/agent-sdk/plugins
