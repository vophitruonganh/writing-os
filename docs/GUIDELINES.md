# Nguyên tắc vận hành `wos`

Tài liệu này nói **cách team làm việc với hệ**, không nói cách chạy lệnh — cái đó ở [`USAGE.md`](USAGE.md). Nó cũng không nói **thế nào là copy tốt**: chuẩn viết nằm trong skill của plugin (`copy-patterns`, `style-en`, `style-vi`) và trong `writing/soul.md` của từng sản phẩm, vì đó là tri thức sản phẩm chứ không phải tri thức của công cụ.

---

## 1. Máy quyết cái gì, người quyết cái gì

Đây là ranh giới quan trọng nhất, và hiểu sai nó là cách nhanh nhất để hệ này thành vô dụng.

**Máy quyết:** có vi phạm cơ học nào không. Term bị cấm, thiếu locale, thiếu placeholder, vượt budget, key trùng, chuỗi kết thúc lửng. Những thứ đếm được và không tranh luận được.

**Người quyết:** canonical term là gì, câu này có đúng ngữ cảnh không, người dùng đọc xong có biết làm gì tiếp không, bản tiếng Việt có tự nhiên không.

Cổng máy bắt được khoảng 40–60% các lớp lỗi, và **toàn bộ phần đó là phần dễ**. Đừng suy ra rằng cổng xanh nghĩa là copy tốt.

**`QUALIFIED` nghĩa là gì:** mười bốn điều kiện kiểm được đều đạt, và bằng chứng cho từng điều kiện do kernel tự tạo ra chứ không do agent khai. **Nó không nghĩa là** câu đó hay. Review MR vẫn phải đọc chữ.

---

## 2. Ai làm gì

| Vai | Việc | Nhịp |
|---|---|---|
| PO / UX | Ratify canonical term từ báo cáo drift. Viết và duyệt `soul.md` | Một buổi khi onboard, rồi khi có drift mới |
| Người viết copy | Dùng `/copy-generate`, sửa theo finding, không sửa cổng | Theo từng yêu cầu |
| Dev | Thêm key i18n, chạy `wos key check` trước khi đặt tên mới | Hằng ngày |
| Người sở hữu cổng | Chỉnh `lint.severity`, xiết baseline, nâng rule từ `warn` lên `error` | Định kỳ, không theo cảm tính |

Chỉ nên có **một người sở hữu cổng cho mỗi sản phẩm**. Nếu ai cũng sửa được `lint.severity` thì `severity` không còn là chính sách, nó thành nút tắt.

---

## 3. Rule mới luôn vào ở `warn`

Không rule nào được sinh ra ở mức `error`. Nâng lên `error` chỉ khi có đủ hai thứ:

1. Fixture từ **corpus thật**, không phải ví dụ tự nghĩ.
2. Tỉ lệ báo sai đã đo trên corpus đó.

Lý do không phải sự cẩn thận chung. Một rule báo sai một lần với người viết là mất niềm tin, và mất niềm tin thì họ tắt cổng chứ không sửa rule. `style/vi/no-word-by-word` là rule rủi ro nhất theo nghĩa này — nó chưa được cài chính vì chưa có dữ liệu để calibrate.

Rule đang sai thì đặt `off` và ghi lý do vào commit. **Đừng nới rule cho nó im.** Một rule bị nới là rule sai âm thầm mãi mãi; một rule bị tắt là món nợ nhìn thấy được.

---

## 4. Baseline chỉ được nhỏ dần

Baseline là cách bật cổng trên corpus bẩn mà không làm đỏ hàng nghìn MR. Nó không phải ân xá.

- Chạy `wos baseline status` định kỳ. Cột **stale** là phần dư có thể bỏ miễn phí.
- `wos baseline write --prune` sau mỗi lần dọn dẹp chuỗi.
- **Không bao giờ ghi lại baseline từ đầu để làm xanh một MR đỏ.** Nếu cần làm vậy, thứ sai là code hoặc rule, không phải baseline.

Baseline khoá theo hash của text, nên sửa chuỗi làm vi phạm thành mới. Đó là cố ý: nó buộc người sửa chuỗi phải sửa cho đạt, thay vì sửa xong vẫn được che.

Baseline phình lên qua ba lần đo liên tiếp là dấu hiệu cổng đang bị đi vòng, không phải dấu hiệu cần baseline lớn hơn.

---

## 5. Glossary: sửa ở đúng layer

Layer xếp từ chung đến riêng, layer sau ghi đè layer trước **theo từng field**. Ba nguyên tắc:

**Sửa ở layer thấp nhất còn đúng.** Term sai cho cả công ty thì sửa ở factory, không copy xuống từng sản phẩm rồi sửa bốn lần.

**Ghi đè là thay hẳn, không hợp nhất.** Khai `forbidden.vi` ở layer sản phẩm là thay cả danh sách của layer trên. Cố ý — nếu hợp nhất thì sản phẩm không bao giờ gỡ được một từ bị cấm oan.

**`note` là chỗ ghi lý do, và nó không vào hash.** Sửa `note` không làm hỏng delivery nào đang chạy. Dùng nó để ghi buổi review nào chốt, và vì sao — sáu tháng sau không ai nhớ.

Muốn biết một canonical đến từ đâu thì `wos glossary compile` trả `provenance` theo từng field, hoặc dùng `/copy-why`.

---

## 6. Tri thức sản phẩm không được vào kernel

Kernel không biết gì về sản phẩm và phải giữ nguyên như vậy. Có test chặn: bất kỳ string literal ngoài ASCII trong `src/` là fail build.

Term, cụm cấm, marker placeholder, ngưỡng, quy ước key — tất cả nằm ở data pack hoặc `writing/` của sản phẩm. Không có ngoại lệ "chỉ một chuỗi thôi": cổng đó không phân biệt được một chuỗi với một nghìn chuỗi, và nó tồn tại vì lần đầu viết spec chúng ta đã hardcode ba cụm tiếng Việt vào danh sách rule mà không ai thấy.

Comment tiếng Việt trong code thì được, và **không bao giờ dịch chúng**.

---

## 7. Đừng sửa tay trong `.wos/run/`

Kernel sở hữu thư mục đó. Mọi file nó ghi đều có hash trong manifest, và verdict kiểm lại. Sửa tay là verdict báo đỏ.

Cần đổi bản nháp thì `run submit` lại rồi chạy lại `lint --run`. Cap ba vòng tính trong một phiên; hết vòng thì mở phiên mới, và số phiên trước được ghi vào record cho người review thấy chứ không chặn.

Nếu ai đó thấy cần sửa tay để verdict xanh, thứ cần sửa là copy hoặc là rule — không phải bằng chứng.

---

## 8. Cổng chặn chỉ ở CI

Hook `PostToolUse` ở máy dev là **cảnh báo**, luôn exit 0. Cố ý: dev thêm key i18n liên tục trong lúc code, hook chặn sẽ khiến người ta tắt plugin trong tuần đầu.

Nghĩa là cổng thật phải ở CI, nơi không tắt được. Đừng dựa vào hook local để đảm bảo gì cả — nó chỉ để thấy sớm.

---

## 9. Nhịp làm việc

**Khi onboard một sản phẩm:** index → báo cáo drift → một buổi ratify → viết glossary → bật cổng (baseline nếu là sản phẩm cũ). Đừng bật cổng trước khi ratify.

**Hằng tuần:** `/copy-audit` để thấy vi phạm mới, cụm drift chờ ratify, và phần baseline dư.

**Khi thêm rule:** rule + fixture dương + fixture âm trong **cùng một commit**, mức `warn`. Rule chỉ có trong tài liệu là rule không tồn tại.

**Khi rule báo sai:** `off` kèm lý do, rồi sửa rule. Không nới.

**Trước khi đặt key mới:** `wos key check` để không thêm biến thể của chuỗi đã có.

---

## 10. Khi hệ nói sai

Hệ này được xây với giả định nó sẽ sai, nên có đường xử lý cho từng kiểu:

| Triệu chứng | Nghĩ tới | Đừng làm |
|---|---|---|
| Cổng đỏ mà copy đúng | Rule chưa calibrate → `off` + ghi lý do | Nới assertion của rule |
| Cổng xanh mà copy sai | Đúng như thiết kế — cổng máy không bắt được ngữ nghĩa | Coi `QUALIFIED` là bảo chứng chất lượng |
| Báo cáo drift quá dài để ratify | Nâng `--threshold`, giảm `--max-cluster-size` | Bỏ qua báo cáo |
| Cụm gần trùng có 40 phần tử | Chuỗi bắc cầu — tách tay hoặc nâng ngưỡng | Ratify cả cụm |
| Verdict đỏ ở `manifest/intact` | Có ai sửa tay trong run directory | Xoá run rồi làm lại mà không tìm hiểu |
| Lint chạy nhanh đáng ngờ | Kiểm hook RTK có đang viết lại `npm run lint` không | Tin exit code 0 |

Dòng cuối là chuyện thật đã xảy ra: `npm run lint` từng bị viết lại thành một lệnh không chạy gì và **vẫn exit 0**. Xem mục "Things that bit us already" trong [`CLAUDE.md`](../CLAUDE.md).

---

## 11. Đo, đừng đoán

Hai con số nên theo dõi, vì chúng chỉ ra chỗ đang thiếu cổng chính xác hơn mọi cảm nhận:

**Tỉ lệ baseline stale.** Cao và tăng nghĩa là chuỗi đang được sửa mà baseline không được dọn. Xiết đi.

**Rule nào fire nhiều nhất.** Nếu một rule chiếm phần lớn finding, hoặc nó đang bắt đúng một vấn đề hệ thống đáng sửa ở gốc, hoặc nó đang báo sai. Cả hai đều cần xử lý, và cách xử lý khác nhau.

Trước khi tăng tốc một khâu, xác định khâu đó có phải nút cổ chai không. Với hệ này, nút cổ chai gần như luôn là **buổi ratify của người**, không phải tốc độ của cổng.
