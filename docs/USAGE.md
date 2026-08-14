# Hướng dẫn sử dụng `wos`

Tài liệu này nói **cách dùng**. Kiến trúc và lý do thiết kế ở [`writing-os-build-spec.md`](../writing-os-build-spec.md); nguyên tắc vận hành cho team ở [`GUIDELINES.md`](GUIDELINES.md).

Mọi lệnh dưới đây đã được chạy thật khi viết tài liệu. Nếu một lệnh không chạy, đó là bug của tài liệu — báo lại.

---

## 0. Chuẩn bị

Cần **Node 24 trở lên** (kernel dùng `node:sqlite` built-in). Kiểm:

```bash
node --version
```

Trong repo `writing-os`, cài devDependencies và chạy cổng một lần cho chắc:

```bash
npm install && make lint && make test
```

Chưa publish lên npm registry, nên hiện gọi trực tiếp:

```bash
node /đường/dẫn/tới/writing-os/src/cli.ts <lệnh> [flags]
```

Trong tài liệu này viết gọn là `wos`. Muốn gọn thật thì thêm alias:

```bash
alias wos='node /đường/dẫn/tới/writing-os/src/cli.ts'
```

---

## 1. Khai báo sản phẩm — việc đầu tiên và bắt buộc

Mọi lệnh đều cần `writing/bindings.jsonc` **trong repo sản phẩm**. Đây là file duy nhất bắt buộc phải viết tay. Bản tối thiểu chỉ cần ba trường:

```jsonc
{
  "product": "product-a",
  "locales": ["en", "vi"],
  "i18n": [
    { "path": "src/locales/{locale}/*.json", "format": "nested-json" }
  ]
}
```

- `{locale}` được thay bằng từng locale trong `locales`.
- `format` là `nested-json` (object lồng nhau) hoặc `flat-json` (key phẳng có dấu chấm).
- Glob chỉ hỗ trợ `*` trong một segment. **Không hỗ trợ `**`** — khai nhiều dòng `i18n` nếu cần.
- Đường dẫn tương đối so với **thư mục cha của `writing/`**, tức là root repo sản phẩm.

Với bấy nhiêu, `wos index *` và `wos lint` đã chạy được. Các trường còn lại thêm dần khi cần, tất cả đều tuỳ chọn:

| Trường | Dùng cho | Thiếu thì sao |
|---|---|---|
| `componentMap` | map key sang loại component (`{"error-message": "errors.*"}`) | không rule nào theo component chạy |
| `budgets` | giới hạn ký tự theo component (`{"button": 25}`) | `length/over-budget` không chạy |
| `glossary.layers` | danh sách file glossary, xếp từ chung đến riêng | glossary rỗng, rule `term/*` không chạy |
| `glossary.componentTags` | gắn term vào component để `wos context` lấy đúng scope | chỉ scope theo term xuất hiện thật trong corpus |
| `lint.severity` | đổi mức từng rule: `error`, `warn`, `off` | mọi rule dùng mức mặc định của nó |
| `content.pack` | file chứa danh sách cụm cấm và marker placeholder | `content/*` không có gì để so |
| `soul` | đường dẫn `writing/soul.md` — voice charter | context packet trả charter rỗng |
| `toneMatrix` | đường dẫn `writing/tone-matrix.jsonc` | tone trả `null` |
| `keyNaming` | quy ước đặt key mới cho `wos key check` | **`key check` từ chối chạy với exit 2** kèm thông báo rõ, chứ không chạy nửa vời |
| `placeholders.optionalIn` | placeholder mà một locale được phép vắng, ví dụ `{"vi": ["plural"]}` | `i18n/missing-variable` báo lỗi cả khi locale đó vốn không cần placeholder ấy |
| `evidenceRefPatterns` | regex cho mã ticket dùng làm evidence | evidence bắt buộc phải là file tồn tại |
| `ledger` | đường dẫn ledger, ví dụ `writing/memory.jsonl` | **không có mặc định** — không khai là không ghi gì, và `/copy-why` không có gì đọc |

Xem `tests/fixtures/newproduct/writing/bindings.jsonc` trong repo này để có ví dụ đầy đủ.

---

## 2. Sản phẩm đã chạy lâu — học corpus trước, đừng gate

Đây là đường đi cho sản phẩm cũ. **Mục tiêu của bước này không phải chặn gì cả**, mà là ra được một bảng để PO/UX ratify.

```bash
wos index build --bindings writing/bindings.jsonc --out /tmp/corpus.db
wos index report --db /tmp/corpus.db --bindings writing/bindings.jsonc --format md > drift.md
```

`drift.md` có năm mục:

1. **Term variants to ratify** — các cụm gần trùng, biến thể dùng nhiều nhất được in đậm làm đề xuất canonical. Đây là mục duy nhất cần quyết định.
2. **Clusters too large to ratify** — cụm phình quá ngưỡng (mặc định 8). Không bị bỏ, nhưng phải tách tay hoặc nâng `--threshold`.
3. **Keys missing a locale** — key có locale này thiếu locale kia.
4. **Placeholders missing a locale** — `{count}` có ở EN mất ở VI.
5. **Over budget** — vượt `budgets`, nếu có khai.
6. **Length ratio distribution** — p50/p90/p99. Con số p90 là thứ để đặt ngưỡng expansion-ratio về sau.

Bảng quá dài để ratify trong một buổi thì siết lại:

```bash
wos index report --db /tmp/corpus.db --bindings writing/bindings.jsonc \
  --format md --threshold 0.75 --max-cluster-size 5 > drift.md
```

`--threshold` cao hơn nghĩa là chỉ báo các cặp giống nhau hơn, ra ít cụm hơn.

**Tìm chuỗi đã tồn tại** trước khi ai đó thêm một biến thể mới:

```bash
wos index query --db /tmp/corpus.db --similar "Thanh toán không thành công" --threshold 0.5
wos index query --db /tmp/corpus.db --term "Đăng xuất"
```

`wos index *` là công cụ đọc — **không bao giờ exit 1**. Findings là dữ liệu, không phải thất bại.

---

## 3. Chốt glossary

Sau khi ratify, viết quyết định vào một file glossary trong repo sản phẩm:

```jsonc
[
  {
    "id": "sign-out",
    "canonical": { "en": "Sign out", "vi": "Đăng xuất" },
    "forbidden": { "en": ["Log out", "Logout"], "vi": ["Thoát"] },
    "note": "Chốt ở buổi review 2026-08-20. Thoát dùng cho đóng dialog, không dùng cho đăng xuất."
  }
]
```

Khai vào bindings, xếp từ chung đến riêng — layer sau ghi đè layer trước **theo từng field**:

```jsonc
"glossary": {
  "layers": [
    "../writing-os/knowledge/factory/glossary.jsonc",
    "writing/glossary.jsonc"
  ]
}
```

Kiểm kết quả compile và xem field nào đến từ layer nào:

```bash
wos glossary compile --bindings writing/bindings.jsonc
```

`provenance` trong output trả lời "canonical tiếng Việt này ai đặt". `hash` là thứ được ghim vào một delivery để phát hiện glossary đổi giữa đường.

**Lưu ý về ghi đè:** layer sau khai `forbidden.vi` thì **thay hẳn** danh sách, không hợp nhất. Cố ý như vậy — nếu hợp nhất thì sản phẩm không bao giờ gỡ được một từ mà layer trên đã cấm.

---

## 4. Bật cổng

### Sản phẩm mới, corpus sạch

Bật thẳng, không cần baseline:

```bash
wos lint --bindings writing/bindings.jsonc
```

Exit `0` nếu không còn finding mức `error`. Finding mức `warn` vẫn in ra nhưng **không** làm fail — rule mới vào ở `warn` cho tới khi đo được tỉ lệ báo sai.

### Sản phẩm cũ, corpus bẩn

Đừng bật trực tiếp — sẽ ra hàng nghìn finding và team sẽ tắt cổng. Chốt hiện trạng thành baseline:

```bash
wos baseline write --bindings writing/bindings.jsonc --out writing/lint-baseline.json
wos lint --bindings writing/bindings.jsonc --baseline writing/lint-baseline.json
```

Lệnh thứ hai giờ chỉ báo vi phạm **mới**. Baseline khoá theo hash của text, nên sửa chuỗi là vi phạm thành mới và bị bắt lại — không dùng baseline để giấu thay đổi được.

Xiết dần theo thời gian:

```bash
wos baseline status --bindings writing/bindings.jsonc --baseline writing/lint-baseline.json
```

Cột **stale** là số entry không còn ứng với chuỗi nào đang sống — chuỗi đã bị xoá hoặc đã sửa. Đó là phần dư có thể bỏ miễn phí:

```bash
wos baseline write --bindings writing/bindings.jsonc --prune \
  --baseline writing/lint-baseline.json --out writing/lint-baseline.json
```

Baseline chỉ được **nhỏ dần**. Một baseline phình lên là ân xá, không phải ratchet.

### Chặn ở CI

Xem phần CI trong [`README.md`](../README.md) — có template cho GitLab, kèm giới hạn thật của từng job.

---

## 5. Viết copy mới qua plugin

Phần trên là kernel, gọi bằng tay. Phần này là plugin Claude Code, gọi bằng ngôn ngữ tự nhiên.

Cài từ marketplace nội bộ:

```
/plugin marketplace add <url-gitlab-của-repo-này>
```

Rồi:

| Lệnh | Làm gì |
|---|---|
| `/copy-learn` | Gói lại mục 2–3 thành hội thoại: đọc bindings, index, báo cáo, dẫn qua ratify. Không tự chốt glossary. |
| `/copy-generate` | Sinh copy mới đi trọn pipeline: brief → contract → candidates → lint → budget → curator → verdict |
| `/copy-audit` | Tổng hợp lint, drift, và phần baseline dư có thể bỏ |
| `/copy-why` | Trả lời "vì sao chữ này" từ provenance glossary và ledger. Không có dữ liệu thì nói không có, không bịa. |

Hai agent chạy phía sau: `copy-writer` sinh bản nháp, `copy-curator` chấm độc lập và **bị cấm sửa** — nó không có quyền Write/Edit, cấm bằng cấu hình chứ không bằng lời nhắc.

**Cấp context cho agent** nếu cần gọi tay:

```bash
wos context --bindings writing/bindings.jsonc --component-type error-message
```

Packet có scope: chỉ term liên quan tới loại component đó, cộng voice charter, tone, budget, và vài ví dụ thật từ corpus. Có `--all` nhưng đó là để debug, không phải để đưa agent — glossary của bốn sản phẩm nhồi vào mỗi lượt là không khả thi về token.

**Đặt key mới** thì kiểm trước khi thêm:

```bash
wos key check --bindings writing/bindings.jsonc --key "checkout.cta.confirm" \
  --text "Xác nhận thanh toán" --index /tmp/corpus.db
```

Nó kiểm tên theo `keyNaming` và báo chuỗi gần trùng đã tồn tại — để dùng lại key thay vì thêm một biến thể nữa.

Lệnh này **bắt buộc** phải có `keyNaming` trong bindings. Thiếu thì nó exit 2 kèm thông báo nói rõ cần thêm gì, chứ không im lặng chỉ kiểm một nửa. `--text` và `--index` tuỳ chọn: không có chúng thì nó chỉ kiểm tên, không tìm được chuỗi trùng.

`/copy-why` chỉ có dữ liệu khi `ledger` được khai trong bindings. Không khai thì `wos delivery validate` không ghi gì và `/copy-why` chỉ trả lời được từ provenance glossary.

---

## 6. Pipeline giao hàng, chạy tay

`/copy-generate` gọi đúng chuỗi này. Biết nó để debug được khi có gì sai:

```bash
# 1. Mở phiên. Brief phải có evidence_refs resolve được, không thì exit 2 và không mở run.
wos run start --bindings writing/bindings.jsonc --brief brief.json

# 2. Nộp bản nháp (tối đa 3 candidate mỗi locale)
wos run submit --bindings writing/bindings.jsonc --run <id> \
  --brief brief.json --contract contract.json --candidates candidates.json

# 3. Kernel tự lint và tự đo budget — đây là bằng chứng, không phải báo cáo
wos lint --bindings writing/bindings.jsonc --run <id> --brief brief.json
wos budget check --bindings writing/bindings.jsonc --run <id> \
  --brief brief.json --contract contract.json

# 4. Curator nộp nhận xét
wos run submit --bindings writing/bindings.jsonc --run <id> --curator curator.json

# 5. Kernel phán
wos delivery validate --bindings writing/bindings.jsonc --run <id> \
  --brief brief.json --contract contract.json
```

Ba verdict:

- **`QUALIFIED`** exit 0 — 14 điều kiện đều đạt
- **`DRAFT_WITH_CONCERNS`** exit 1 — run nguyên vẹn nhưng có điều kiện chưa đạt
- **`BLOCKED_BY_EVIDENCE`** exit 1 — evidence của brief biến mất **sau khi** run đã mở

Brief thiếu evidence từ đầu thì bị chặn ở bước 1 với **exit 2**, không có verdict — vì chưa có run nào để phán.

Xem run đang ở đâu:

```bash
wos run status --bindings writing/bindings.jsonc --run <id>
```

**Không sửa tay bất cứ gì trong `.wos/run/`.** Kernel sở hữu thư mục đó và ghi manifest hash cho mọi file nó tạo. Sửa một file là verdict báo `manifest/intact` đỏ. Cần sửa bản nháp thì `run submit` lại rồi chạy lại lint.

Cap ba vòng sửa tính **trong một phiên**. Mở phiên mới cho cùng một brief thì bộ đếm mới, và số phiên trước được ghi vào record cho người review thấy — nó không chặn.

---

## 7. Drift giữa các sản phẩm

Cần index hợp nhất và glossary của nhiều sản phẩm:

```bash
wos index build \
  --bindings ../product-a/writing/bindings.jsonc \
  --bindings ../product-b/writing/bindings.jsonc \
  --out /tmp/all.db

wos glossary compile \
  --bindings ../product-a/writing/bindings.jsonc \
  --bindings ../product-b/writing/bindings.jsonc
```

Rule `term/cross-product-drift` báo khi cùng một `id` term mang canonical khác nhau giữa hai sản phẩm. "Cùng một concept" được xác định bằng **id term**, không bằng suy đoán ngữ nghĩa — kernel không đoán.

`wos index report` **từ chối** index hợp nhất, có báo lỗi rõ ràng: bảng của nó khoá theo `key` nên hai sản phẩm trùng key sẽ che findings thật của nhau.

---

## 8. MCP cho surface ngoài Claude Code

```bash
wos mcp serve
```

Stdio JSON-RPC, bốn tool đọc: `glossary_lookup`, `corpus_search`, `lint_text`, `context_packet`. Không có workflow, không có verdict — nó chỉ là một đường truyền khác của kernel. Cấu hình phía client theo cách client đó khai MCP server.

---

## 9. Tra lệnh nhanh

| Lệnh | Bắt buộc | Tuỳ chọn |
|---|---|---|
| `index build` | `--bindings` (lặp được), `--out` | — |
| `index query` | `--db`, và một trong `--term` / `--similar` | `--threshold` |
| `index report` | `--db`, `--bindings` | `--format md`, `--threshold`, `--df-cutoff`, `--max-cluster-size` |
| `glossary compile` | `--bindings` (lặp được) | `--out` |
| `lint` | `--bindings` | `--run` (kèm `--brief`), `--baseline`, `--file` |
| `baseline write` | `--bindings`, `--out` | `--prune` (kèm `--baseline`) |
| `baseline status` | `--bindings`, `--baseline` | — |
| `context` | `--bindings` | `--component-type`, `--surface`, `--all`, `--max-examples` |
| `brief validate` | `--bindings`, `--brief` | — |
| `contract validate` | `--bindings`, `--brief`, `--contract` | — |
| `run start` | `--bindings`, `--brief` | — |
| `run status` | `--bindings`, `--run` | — |
| `run submit` | `--bindings`, `--run`, và `--candidates` (kèm `--brief`, `--contract`) hoặc `--curator` | — |
| `budget check` | `--bindings`, `--run`, `--brief`, `--contract` | — |
| `delivery validate` | `--bindings`, `--run`, `--brief`, `--contract` | — |
| `key check` | `--bindings`, `--key` | `--text`, `--index`, `--threshold` |
| `mcp serve` | — | — |

**Exit code:** `0` đạt · `1` có finding mức `error` hoặc verdict không phải `QUALIFIED` · `2` input sai. Lệnh `index *` và `baseline status` là công cụ đọc, không bao giờ exit `1`.

---

## 10. Những thứ chưa dùng được — nói trước để không mất thời gian

Đọc mục này trước khi lên kế hoạch triển khai.

**Chưa có sản phẩm thật nào chạy qua.** Toàn bộ hệ được chứng minh trên fixture. `wos index report` chưa từng nhìn thấy một cây i18n thật.

**Glossary mặc định gần như trống.** `knowledge/factory/glossary.jsonc` có ba term chung, `content.jsonc` có một cụm cấm. Chúng là chỗ để bắt đầu, không phải từ điển. Bật cổng dựa trên chúng là chặn merge bằng một từ điển chưa ai duyệt.

**Job CI `wos-delivery` chưa chạy được end-to-end.** Nó cần run directory được commit vào MR cùng một commit trailer, mà **chưa có lệnh nào của kernel tạo ra cây đó hay in ra dòng trailer**. Hiện là quy ước làm tay. Job `wos-lint` thì chạy được ngay.

**URL marketplace là placeholder.** Phải thay bằng URL GitLab thật trước khi ai đó chạy `/plugin marketplace add`.

**Ba rule trong spec chưa cài:** `style/vi/no-word-by-word` (cần danh sách calque đo từ corpus thật), `i18n/expansion-ratio` (cần p90 thật), `content/vague-error` (linter xấp xỉ kém việc này). Không có nghĩa là không quan trọng — có nghĩa là chưa có dữ liệu để calibrate.

**Giới hạn của tamper-evidence.** Sửa một file trong run directory thì bị bắt. Sửa cả manifest thì sidecar bắt. Sửa nhất quán cả sidecar thì kernel **không** bắt được — điều này được ghim bằng `tests/delivery-forgery.test.ts` và giải thích ở spec §4.5. Lớp bù là CI dựng lại verdict độc lập, và lớp đó vướng đúng cái giới hạn nêu ở trên.

**Verdict `QUALIFIED` không phải lời khẳng định chất lượng.** Nó nói: các cổng máy kiểm được đều đạt. Nó không nói câu đó hay, đúng ngữ cảnh, hay đúng thứ người dùng cần. Xem [`GUIDELINES.md`](GUIDELINES.md).
