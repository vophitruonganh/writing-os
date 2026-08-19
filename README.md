# writing-os

Một plugin Claude Code giúp đội sản phẩm viết và giữ nhất quán chữ nghĩa trên giao diện: nút bấm,
thông báo lỗi, trạng thái rỗng, hộp thoại xác nhận — trên mọi ngôn ngữ sản phẩm hỗ trợ.

Bên dưới plugin là `wos`, một kernel CLI **không gọi model, không gọi mạng, không có runtime
dependency nào**. Kernel đo và chặn; model chỉ đề xuất chữ. Ranh giới đó là lý do kết quả của nó
lặp lại được: chạy hai lần trên cùng dữ liệu cho ra byte giống hệt nhau.

Kernel được đóng gói sẵn trong plugin. **Cài plugin là xong, không phải cài thêm gì.**

---

## Nó giải quyết chuyện gì

Sản phẩm chạy vài năm thì chữ nghĩa trôi. Cùng một hành động có ba cách gọi ở ba màn hình. Bản
tiếng Anh nói một đằng, bản dịch nói một nẻo. Nút "Lưu" ở màn này dài gấp đôi màn kia và vỡ layout
trên mobile. Không ai cố ý; nó tích lại từ hàng trăm lần sửa nhỏ mà không ai nhìn được toàn cảnh.

`writing-os` làm bốn việc:

1. **Đọc toàn bộ file i18n** và chỉ ra chỗ trôi — cùng nghĩa nhưng khác chữ, chuỗi trùng hệt nhau
   dưới nhiều key khác nhau, locale thiếu bản dịch, biến `{name}` có ở bản này mà mất ở bản kia.
2. **Chốt từ điển thuật ngữ** (glossary) do người quyết, rồi bắt code tuân theo.
3. **Chặn ở CI**: merge request nào đụng file i18n mà vi phạm thì pipeline đỏ.
4. **Viết copy mới qua hai agent tách biệt** — một agent viết, một agent chấm, và agent chấm
   *không có quyền sửa chữ*. Kết luận cuối do kernel phán từ bằng chứng, không phải do model tự nhận.

---

## Cài đặt

Cần **Node 24 trở lên** (kernel dùng tính năng chạy TypeScript trực tiếp và `node:sqlite` của Node 24).

Trong Claude Code, chạy ba lệnh:

```
/plugin marketplace add https://github.com/vophitruonganh/writing-os.git
```

```
/plugin install writing-os@writing-os-marketplace
```

```
/reload-plugins
```

Lệnh thứ ba chỉ cần nếu bản tóm tắt sau khi cài yêu cầu.

Kiểm tra cài được chưa — mở một session mới và gõ `/copy-` , nếu thấy gợi ý `copy-learn`,
`copy-generate`, `copy-audit`, `copy-why` là xong.

---

## Bắt đầu: khai báo sản phẩm

Đây là **việc đầu tiên và bắt buộc**. Plugin không đoán file i18n nằm đâu, và một glob sai không
báo lỗi — nó chỉ lặng lẽ index nhầm file hoặc không index gì cả, rồi báo cáo về rỗng một cách khó
hiểu.

Tạo file `writing/bindings.jsonc` trong repo sản phẩm:

```jsonc
{
  // Tên sản phẩm, chỉ để hiển thị trong báo cáo.
  "product": "acme-console",

  // Mọi locale sản phẩm hỗ trợ. Locale nào thiếu bản dịch sẽ thành finding.
  "locales": ["en", "vi"],

  // File i18n nằm đâu, định dạng gì. {locale} là biến, không phải thư mục thật.
  "i18n": [
    { "path": "src/locales/{locale}/*.json", "format": "nested-json" }
  ],

  // Key nào thuộc loại component nào — để biết áp ngân sách ký tự nào.
  "componentMap": {
    "*.button.*": "button",
    "*.tooltip.*": "tooltip",
    "*.toast.*": "toast"
  },

  // Ngân sách ký tự tối đa cho từng loại component.
  "budgets": { "button": 25, "tooltip": 80, "toast": 90, "push": 120 },

  // Từ điển thuật ngữ. Để rỗng lúc mới bắt đầu — mục "Chốt glossary" bên dưới giải thích vì sao.
  "glossary": { "layers": [], "componentTags": {} },

  // Mức độ nghiêm trọng của từng rule: "error" chặn merge, "warn" chỉ cảnh báo, "off" tắt hẳn.
  "lint": { "severity": {} }
}
```

Chưa biết điền gì thì đừng đoán — gõ `/copy-learn`, nó sẽ hỏi từng câu một rồi viết file này giúp.

---

## Bốn lệnh, dùng khi nào

### `/copy-learn` — sản phẩm đã chạy lâu, chưa từng dùng tool này

Chạy đầu tiên. Nó index toàn bộ corpus, dựng báo cáo, rồi ngồi cùng bạn biến các cụm chữ trôi
thành mục từ điển nháp.

**Nó không bao giờ tự chốt từ điển.** Nó ghi ra `writing/glossary-draft.jsonc` và dừng. Việc đưa
file đó vào `glossary.layers` — tức là bật hiệu lực — là hành động của con người, làm có ý thức,
sau khi đã đọc hết.

Một điều nên biết trước: trên corpus thật đầu tiên tool này chạy, **17% số key là chuỗi trùng hệt
nhau** dưới các key khác nhau. Nhóm đó không cần bàn bạc gì — không có gì để chọn, chỉ có key để
gộp. Làm nhóm đó trước, luôn luôn.

Nếu số cụm còn lại quá lớn cho một buổi, đừng nâng ngưỡng để ép nó nhỏ lại. Đo trên corpus 3.024
chuỗi song ngữ:

| `--threshold` | số cụm | cụm quá lớn |
|---|---|---|
| 0.6 (mặc định) | 206 | 13 |
| 0.7 | 133 | 0 |
| 0.8 | 99 | 0 |
| 0.9 | 60 | 0 |

Lên 0.7 thì hết hẳn cụm quá lớn — đáng làm. Qua đó thì đường cong gần như phẳng, vì phần còn lại
là chữ thật sự khác nhau. Lúc đó cách đúng là **chia phạm vi theo tính năng** (`auth.*` một buổi,
`billing.*` buổi sau), làm xong hẳn một mảng, chứ không phải nếm thử cả sản phẩm rồi không xong
mảng nào.

### `/copy-audit` — xem hiện trạng, không sửa gì

Chạy `wos lint`, `wos index report`, `wos baseline status`, rồi tóm tắt cái gì đáng làm: vi phạm
mới, cụm chờ chốt, và bao nhiêu phần baseline có thể cắt bỏ miễn phí. Chỉ báo cáo, không đụng vào
file nào.

Dùng định kỳ — đầu sprint, hoặc trước khi siết một rule từ `warn` lên `error`.

### `/copy-generate` — viết chữ mới cho một tính năng

Đây là đường giao hàng đầy đủ, và là phần khác biệt nhất so với "nhờ AI viết hộ".

Bạn viết một **brief** mô tả cần chữ gì, cho màn nào, ràng buộc gì, kèm dẫn chứng. Rồi:

1. Kernel mở một phiên chạy và khoá brief lại bằng mã băm.
2. `copy-writer` sinh tối đa 3 phương án mỗi locale.
3. Kernel **tự** chạy lint và tự đo ngân sách ký tự trên chính các phương án đó, ghi kết quả vào
   thư mục phiên chạy. Đây là bằng chứng, không phải lời model tự báo.
4. `copy-curator` chấm — agent này bị cấm quyền `Write`, `Edit`, `NotebookEdit` ở tầng cấu hình,
   nên nó **không thể** vừa chấm vừa sửa.
5. Kernel phán một trong ba: `QUALIFIED`, `DRAFT_WITH_CONCERNS`, `BLOCKED_BY_EVIDENCE`.

Chỉ khi `QUALIFIED` thì chữ mới được ghi vào file i18n.

Vì sao rườm rà vậy: model rất giỏi tự tuyên bố bản nháp của mình đã đạt. Kiến trúc này lấy quyền
tuyên bố đó khỏi tay model. Verdict được tính lại từ file do kernel ghi, và kernel kiểm tra cả
**quan hệ giữa các file** — bằng chứng lint có đúng là của các phương án hiện tại không, contract
có đúng là của brief này không, `bindings.jsonc` có bị nới lỏng giữa chừng không.

Hai đợt review đối kháng đã tìm ra sáu cách đạt `QUALIFIED` mà không sửa một dòng chữ nào. Cả sáu
đã bịt và kiểm chứng lại bằng tay. Bài học ghi ở spec §4.5: *băm từng file thì bảo vệ được file,
không bảo vệ được quan hệ giữa các file — mà verdict nằm ở quan hệ.*

### `/copy-why` — "sao lại viết thế này?"

Trả lời từ hai nguồn do kernel giữ: từ điển (layer nào cấp canonical này) và sổ quyết định
(`writing/memory.jsonl` — brief này đã qua những lần giao hàng nào, mỗi lần verdict ra sao).

Nguồn nào không có dữ liệu thì nó nói thẳng là không có, chứ không đoán.

---

## Cái chạy tự động: hook cảnh báo khi sửa

Plugin cài một hook `PostToolUse`. Mỗi lần Claude sửa hoặc tạo một file, hook kiểm tra xem có phải
file i18n không; nếu phải thì chạy `wos lint --file` và in cảnh báo.

**Hook này luôn exit 0.** Nó không bao giờ chặn thao tác sửa. Nó chỉ nói ngay lúc bạn còn đang nhìn
vào chỗ đó, thay vì để bạn phát hiện ở CI ba mươi phút sau.

Chặn thật chỉ có ở CI. Đó là chủ ý: cổng chặn nằm ở nơi cả đội thấy chung, không nằm ở máy cá nhân.

---

## Bật cổng chặn

### Sản phẩm mới, corpus sạch

Không cần làm gì thêm. Rule vi phạm ở mức `error` là pipeline đỏ ngay.

### Sản phẩm cũ, corpus bẩn

Đừng bật thẳng — sẽ có hàng trăm finding và cả đội tắt cổng trong ngày đầu. Chụp lại hiện trạng
làm mốc:

```bash
wos baseline write --bindings writing/bindings.jsonc --out writing/lint-baseline.json
```

Từ đó vi phạm **mới** bị chặn, vi phạm cũ được bỏ qua cho tới khi dọn dần. Baseline chỉ được nhỏ
đi, không bao giờ được phình to — `wos baseline status` cho biết còn bao nhiêu mục đã tự hết hiệu
lực và cắt được miễn phí.

### Rule mới luôn vào ở `warn`

Rule chưa hiệu chỉnh trên corpus thật thì chưa được quyền chặn merge. Ví dụ thật: ngưỡng giãn độ
dài p90 đo trên fixture ra 1.125, đo trên corpus thật ra **1.4**; và `{plural}` sinh ra 8 báo động
giả trong tiếng Việt. Nếu hai rule đó vào thẳng ở `error`, cổng sẽ chặn nhầm ngay hôm đầu.

---

## Đa sản phẩm, đa domain

Kernel **không chứa một chữ nào của domain nào**. Có một test (`tests/domain-leak.test.ts`) quét
mọi string literal trong `src/` và fail build nếu thấy ký tự ngoài ASCII hoặc cụm từ thuộc nghiệp
vụ. Toàn bộ tri thức sản phẩm sống trong `writing/bindings.jsonc`, glossary layer, và content pack
của riêng sản phẩm đó.

Nghĩa là: một sản phẩm fintech giọng trang trọng và một sản phẩm game giọng suồng sã dùng chung
đúng một kernel, khác nhau ở file cấu hình. Muốn so trôi chữ **giữa** các sản phẩm thì truyền
nhiều `--bindings` vào cùng một lệnh `wos glossary compile`.

Glossary xếp theo **layer**, ghi đè theo từng field chứ không hợp nhất: layer nền dùng chung cho
cả công ty, layer sản phẩm ghi đè phần khác biệt, và báo cáo cho biết chính xác canonical này đến
từ layer nào.

---

## Dùng kernel trực tiếp (không qua plugin)

Plugin là lớp ngôn ngữ tự nhiên đặt lên trên. Bên dưới là CLI, chạy tay được, và CI chạy chính nó:

| Lệnh | Làm gì |
|---|---|
| `wos index build` | Dựng chỉ mục corpus |
| `wos index query` | Tra một key hoặc một chuỗi |
| `wos index report` | Báo cáo trôi chữ, để chốt từ điển |
| `wos glossary compile` | Gộp các layer thành từ điển có hiệu lực |
| `wos lint` | Soát toàn bộ corpus |
| `wos baseline write` / `status` | Chụp mốc và theo dõi mốc co lại |
| `wos context` | Lấy ngữ cảnh quanh một key |
| `wos brief validate` / `contract validate` | Kiểm brief và contract trước khi mở phiên |
| `wos run start` / `status` / `submit` | Vòng đời phiên giao hàng |
| `wos budget check` | Đo ngân sách ký tự, ghi bằng chứng vào phiên |
| `wos delivery validate` | Tính verdict từ bằng chứng do kernel ghi |
| `wos key check --key <key>` | Kiểm **một** key đề xuất: sai quy ước đặt tên, và có trùng chuỗi đã có không |
| `wos mcp serve` | Mở kernel qua MCP cho surface ngoài Claude Code |

Mã thoát: `0` đạt, `1` có vi phạm mức `error` sống sót qua baseline, `2` đầu vào sai. Nhóm lệnh
`wos index *` mang tính thông tin nên **không bao giờ** exit `1` — finding là dữ liệu, không phải
thất bại.

Chạy thử ngay trên fixture của repo:

```bash
node src/cli.ts index build --bindings tests/fixtures/corpus/writing/bindings.jsonc --out /tmp/wos.db
```

Muốn so trôi chữ giữa nhiều sản phẩm thì truyền `--bindings` nhiều lần vào cùng một lệnh
`wos glossary compile`. `wos mcp serve` nói giao thức MCP trên stdio — gửi `tools/list` vào là nó
liệt kê tool, dùng được cho editor hay chatbot ngoài Claude Code.

---

## Chặn ở CI

Hai template trong `ci/`:

- `ci/gitlab-wos-lint.yml` — chạy trên MR đụng `locales/**/*` hoặc `writing/**/*`, chỉ fail khi có
  finding mức `error`. Xuất envelope JSON thành artifact để reviewer đọc không cần lội log. Tự
  truyền `--baseline` nếu `writing/lint-baseline.json` tồn tại, nên cùng một template phục vụ được
  cả sản phẩm mới lẫn sản phẩm cũ mà không phải sửa job.
- `ci/gitlab-wos-delivery.yml` — tính lại verdict `wos delivery validate` một cách độc lập, thay vì
  tin vào cái agent báo ở máy cá nhân. Chỉ chạy trên MR đụng `writing/delivery/**/*`.

**Chưa dùng được như đang viết:** hai template dùng `include: project:` của GitLab CI, vốn đòi repo
template nằm cùng instance GitLab với repo sản phẩm — nhưng kernel giờ ở GitHub. Phải chọn một
hướng (mirror sang GitLab, hoặc đổi sang `include: remote:`) trước khi bật cổng thật.

Ngoài ra job `wos-delivery` cần một `wos run export` chưa được viết, nên hôm nay việc dựng cây
`writing/delivery/<id>/` là quy ước làm tay có tài liệu, chưa phải tự động.

---

## Nó đã được chứng minh tới đâu

Nói trước để không ai lên kế hoạch dựa trên kỳ vọng sai.

**Đã có cổng máy canh:** 457 test, `make lint` sạch. Mọi rule đều có fixture đúng và fixture sai đi
kèm — rule chỉ tồn tại trong văn bản mà không có test thì coi như không tồn tại. Cấu trúc plugin bị
ghim theo danh sách chính xác, xoá một component là suite đỏ chứ không phải plugin lặng lẽ teo đi.

**Chưa chứng minh trên sản phẩm thật:** toàn bộ những gì ở trên chạy trên fixture, kể cả các phiên
giao hàng giả mà verdict từ chối. Định nghĩa hoàn thành thật sự trong spec đòi ba thứ chưa có: một
corpus sản phẩm thật, một máy thứ hai thật cài plugin từ marketplace, và một yêu cầu thật đi trọn
đường brief → `QUALIFIED` → merge request.

Ba rule còn treo chờ hiệu chỉnh trên corpus thật: `style/vi/no-word-by-word`,
`i18n/expansion-ratio`, `content/vague-error`.

## Đọc tiếp

- **[`docs/USAGE.md`](docs/USAGE.md)** — hướng dẫn đầy đủ bằng tiếng Việt, có tra lệnh kèm cờ thật.
  Đọc mục 10 trước nếu đang lên kế hoạch triển khai: nó liệt kê thứ chưa dùng được.
- **[`docs/GUIDELINES.md`](docs/GUIDELINES.md)** — đội vận hành ra sao: ai quyết cái gì, chính sách
  severity, kỷ luật baseline, và `QUALIFIED` thực sự khẳng định điều gì (và không khẳng định điều gì).
- **[`writing-os-build-spec.md`](writing-os-build-spec.md)** — kiến trúc, bất biến, và lý do đằng
  sau từng quyết định.
- **[`plugin/README.md`](plugin/README.md)** — cấu trúc plugin và các bẫy của Claude Code plugin
  spec đã gặp.

## Phát triển

```bash
make lint && make test
```

`make bundle` dựng lại kernel biên dịch trong `plugin/bin/`. Hai test sẽ đỏ nếu bản đó cũ so với
`src/`, nên không thể quên bước này rồi để người dùng lãnh hậu quả.

Một số bất biến do test canh, phá là suite đỏ chứ không chỉ bị nhắc lúc review: **không runtime
dependency**, **không chuỗi ngôn ngữ tự nhiên trong `src/`**, **output tất định** (không
`Date.now()`, không `Math.random()`, không lặp Map/Set ra stdout mà không sort), và **TypeScript
strict** không `enum`/`namespace`/parameter property.
