# テーブル定義書

**文書ID**: DOC-008
**版数**: 1.2（ドラフト）
**工程**: 詳細設計
**前提文書**: DOC-005 ER図・データモデル設計書 / DOC-007 機能設計書
**位置づけ**: 論理データモデルを物理テーブルとして定義する。

---

## 1. 前提と共通規約

### 1.1 DBMS前提

| 項目 | 内容 |
|---|---|
| DBMS | MySQL 8.0互換（クラウドマネージドDB、マルチAZ構成） |
| 文字コード | utf8mb4 / utf8mb4_ja_0900_as_cs |
| ストレージエンジン | InnoDB |
| トランザクション分離レベル | READ COMMITTED |
| タイムゾーン | UTC で保持し、アプリケーション層でJSTへ変換 |

分離レベルをREPEATABLE READ（MySQL既定）ではなくREAD COMMITTEDとする理由は、在庫引当（DOC-007 3.1）でギャップロックによる想定外のロック範囲拡大を避けるためである。

### 1.2 命名規則

| 対象 | 規則 | 例 |
|---|---|---|
| テーブル名 | スネークケース、複数形は用いない | `order_item` |
| カラム名 | スネークケース | `total_amount` |
| 主キー | `<テーブル名>_id` | `order_id` |
| 外部キー | 参照先の主キー名と同一 | `member_id` |
| インデックス | `idx_<テーブル>_<カラム>` | `idx_order_member_id` |
| ユニーク制約 | `uk_<テーブル>_<カラム>` | `uk_member_email` |
| 状態カラム | `status` | — |

### 1.3 共通カラム

全テーブルに以下を持つ。

| カラム名 | 型 | NULL | 説明 |
|---|---|---|---|
| created_at | DATETIME(6) | × | 作成日時 |
| updated_at | DATETIME(6) | × | 更新日時 |
| created_by | VARCHAR(64) | ○ | 作成者（管理者操作時は管理者ID、システム処理時は処理名） |
| updated_by | VARCHAR(64) | ○ | 更新者 |

以降の各テーブル定義では共通カラムを省略する。

### 1.4 型の方針

| 用途 | 型 | 理由 |
|---|---|---|
| 金額 | INT（円単位） | 丸め誤差の排除（DP-06）。最大約21億円で十分 |
| ID | BIGINT AUTO_INCREMENT | 5年で165万件の注文（NFR-P-11）。将来余裕を持たせる |
| 区分値 | VARCHAR(32) | ENUMは値追加時にDDL変更を要するため用いない |
| 日時 | DATETIME(6) | マイクロ秒精度。ログ突合に用いる |
| 日付のみ | DATE | 期限・契約日など |
| 真偽値 | TINYINT(1) | — |
| 暗号化対象 | VARBINARY | AES暗号化後のバイト列を格納（NFR-S-08） |

### 1.5 論理削除

`member` と `orders` は物理削除しない（DP-04）。それぞれ `withdrawn_at` `cancelled_at` 等の日時カラムで表現し、削除フラグは設けない。「いつ」の情報が失われないためである。

### 1.6 楽観ロック

DOC-007 9章で楽観ロックとした `orders` `member` `member_address` には `version` カラム（INT、既定0）を設ける。以降の定義に明記する。

---

## 2. 会員系

### 2.1 member（会員）

| カラム名 | 論理名 | 型 | NULL | 既定 | 説明 |
|---|---|---|---|---|---|
| member_id | 会員ID | BIGINT | × | AUTO | PK |
| email | メールアドレス | VARCHAR(255) | × | — | UK |
| email_hash | 検索用ハッシュ | VARBINARY(32) | × | — | 暗号化検索用（TBD-08対応） |
| password_hash | パスワードハッシュ | VARCHAR(255) | × | — | bcrypt（NFR-S-03） |
| name_enc | 氏名 | VARBINARY(512) | × | — | 暗号化 |
| name_kana_enc | 氏名カナ | VARBINARY(512) | ○ | — | 暗号化 |
| phone_enc | 電話番号 | VARBINARY(256) | ○ | — | 暗号化 |
| member_rank | 会員ランク | VARCHAR(32) | × | 'GENERAL' | GENERAL / PLUS |
| email_verified_at | メール確認日時 | DATETIME(6) | ○ | NULL | 未確認はNULL |
| login_failure_count | ログイン失敗回数 | INT | × | 0 | NFR-S-06 |
| locked_until | ロック解除日時 | DATETIME(6) | ○ | NULL | — |
| last_login_at | 最終ログイン日時 | DATETIME(6) | ○ | NULL | — |
| withdrawn_at | 退会日時 | DATETIME(6) | ○ | NULL | 論理削除 |
| version | バージョン | INT | × | 0 | 楽観ロック |

**インデックス**：`uk_member_email_hash (email_hash)`、`idx_member_rank (member_rank)`

**設計上の注意**：`email` は暗号化せず平文で保持する。ログイン時の検索に用いるためである。ただし `email_hash` を別途持ち、検索はハッシュ経由とすることで、将来 `email` を暗号化に切り替えられる構造にしておく。

### 2.2 member_address（配送先）

| カラム名 | 論理名 | 型 | NULL | 既定 | 説明 |
|---|---|---|---|---|---|
| address_id | 配送先ID | BIGINT | × | AUTO | PK |
| member_id | 会員ID | BIGINT | × | — | FK → member |
| recipient_name_enc | 宛名 | VARBINARY(512) | × | — | 暗号化 |
| postal_code | 郵便番号 | VARCHAR(8) | × | — | ハイフンなし |
| prefecture | 都道府県 | VARCHAR(16) | × | — | 配送料算出に用いるため平文 |
| address_enc | 住所 | VARBINARY(1024) | × | — | 暗号化 |
| phone_enc | 電話番号 | VARBINARY(256) | × | — | 暗号化 |
| is_default | 既定フラグ | TINYINT(1) | × | 0 | — |
| version | バージョン | INT | × | 0 | — |

**インデックス**：`idx_address_member_id (member_id)`

`prefecture` のみ平文とするのは、配送料・お届け可能日の算出（FR-063）で条件検索が必要なためである。個人特定性が低い粒度に限って平文とする判断。

### 2.3 plus_subscription（Plus契約）

| カラム名 | 論理名 | 型 | NULL | 既定 | 説明 |
|---|---|---|---|---|---|
| subscription_id | 契約ID | BIGINT | × | AUTO | PK |
| member_id | 会員ID | BIGINT | × | — | FK、UK |
| status | 状態 | VARCHAR(32) | × | — | ACTIVE / CANCELLED / EXPIRED |
| started_on | 開始日 | DATE | × | — | — |
| next_renewal_on | 次回更新日 | DATE | ○ | — | 解約後はNULL |
| cancelled_on | 解約日 | DATE | ○ | NULL | — |

**インデックス**：`uk_plus_member_id (member_id)`、`idx_plus_renewal (status, next_renewal_on)`

更新課金バッチ（B-05）が `status='ACTIVE' AND next_renewal_on = 当日` で抽出するため、複合インデックスを張る。

---

## 3. 商品・在庫系

### 3.1 product（製品）

| カラム名 | 論理名 | 型 | NULL | 既定 | 説明 |
|---|---|---|---|---|---|
| product_id | 製品ID | BIGINT | × | AUTO | PK |
| category_id | カテゴリID | BIGINT | × | — | FK |
| product_name | 製品名 | VARCHAR(128) | × | — | — |
| series_code | シリーズコード | VARCHAR(32) | × | — | PHONE / BOOK / BUDS / WATCH |
| description | 説明 | TEXT | ○ | — | — |
| status | 状態 | VARCHAR(32) | × | 'DRAFT' | DRAFT / PUBLISHED / DISCONTINUED |
| published_at | 公開日時 | DATETIME(6) | ○ | NULL | 予約公開に用いる |
| sort_order | 表示順 | INT | × | 0 | — |

**インデックス**：`idx_product_status (status, published_at)`、`idx_product_category (category_id)`

### 3.2 sku（販売単位）

| カラム名 | 論理名 | 型 | NULL | 既定 | 説明 |
|---|---|---|---|---|---|
| sku_id | SKU ID | BIGINT | × | AUTO | PK |
| product_id | 製品ID | BIGINT | × | — | FK |
| sku_code | SKUコード | VARCHAR(32) | × | — | UK。物流と共通 |
| capacity | 容量 | VARCHAR(16) | ○ | NULL | 128GB 等 |
| color | 色 | VARCHAR(32) | ○ | NULL | — |
| memory | メモリ | VARCHAR(16) | ○ | NULL | Bookのみ |
| price | 価格 | INT | × | — | 税込・円 |
| status | 状態 | VARCHAR(32) | × | 'ACTIVE' | ACTIVE / SUSPENDED / DISCONTINUED |
| bucket_count | 在庫分割数 | INT | × | 8 | TBD-05への回答（3.5） |
| allow_convenience_payment | コンビニ決済可否 | TINYINT(1) | × | 1 | TBD-01への回答（3.6） |
| requires_serial | シリアル管理要否 | TINYINT(1) | × | 0 | TBD-07関連 |

**インデックス**：`uk_sku_code (sku_code)`、`idx_sku_product (product_id, status)`

### 3.3 inventory（在庫集計）

| カラム名 | 論理名 | 型 | NULL | 既定 | 説明 |
|---|---|---|---|---|---|
| sku_id | SKU ID | BIGINT | × | — | PK（FK兼用） |
| total_quantity | 総在庫数 | INT | × | 0 | 引当済を含む実在庫 |
| reserved_quantity | 引当済数 | INT | × | 0 | — |
| low_stock_threshold | 僅少閾値 | INT | × | 5 | FR-060 |
| last_verified_at | 最終整合検証日時 | DATETIME(6) | ○ | NULL | B-07が更新 |

主キーを `sku_id` とし、SKUと1対1にする。サロゲートキーは設けない。

### 3.4 inventory_bucket（分割在庫）

| カラム名 | 論理名 | 型 | NULL | 既定 | 説明 |
|---|---|---|---|---|---|
| bucket_id | バケットID | BIGINT | × | AUTO | PK |
| sku_id | SKU ID | BIGINT | × | — | FK |
| bucket_no | バケット番号 | INT | × | — | 0 起点 |
| available_quantity | 引当可能数 | INT | × | 0 | — |

**インデックス**：`uk_bucket_sku_no (sku_id, bucket_no)`

**制約**：`available_quantity >= 0`（CHECK制約）。アプリケーション側の判定漏れがあっても在庫がマイナスにならないよう、DB層で担保する。

### 3.5 在庫分割数の決定（TBD-05への回答）

| SKU区分 | bucket_count | 根拠 |
|---|---|---|
| 通常SKU | 8 | 平常時の注文（900件/日）では競合はほぼ発生しない。8で十分 |
| 発売直後の主力SKU | 32 | ピーク時の瞬間集中（3,000件/10分＝5件/秒）を分散させる |
| 在庫数が分割数を下回る場合 | 実在庫数と同数 | 空バケットを走査する無駄を避ける |

`bucket_count` をSKU属性としたことで、発売前に個別設定できる。ただしDOC-007 3.3の制約により、**販売中のSKUに対する変更は行わない**。変更が必要な場合は販売を一時停止し、在庫を再配分する。

### 3.6 コンビニ決済の可否（TBD-01への回答）

`sku.allow_convenience_payment` を設け、既定を「可」とする。発売直後の高需要SKUは「不可」に設定する。

| 決済手段 | 引当タイミング | 引当保持期限 |
|---|---|---|
| クレジット・キャリア決済 | 注文確定時（与信と同時） | — |
| コンビニ決済（可のSKU） | 注文確定時 | 3日。未入金で自動解放 |
| コンビニ決済（不可のSKU） | — | 決済手段として選択不可 |

カート内に1つでも「不可」のSKUが含まれる場合、コンビニ決済を選択肢から除外する。TBD-01をクローズする。

### 3.7 inventory_transaction（在庫増減履歴）

| カラム名 | 論理名 | 型 | NULL | 既定 | 説明 |
|---|---|---|---|---|---|
| transaction_id | 履歴ID | BIGINT | × | AUTO | PK |
| sku_id | SKU ID | BIGINT | × | — | FK |
| bucket_no | バケット番号 | INT | ○ | NULL | 調整時はNULL |
| transaction_type | 増減種別 | VARCHAR(32) | × | — | RESERVE / RELEASE / SHIP / RETURN / ADJUST / RESTOCK |
| quantity | 増減数 | INT | × | — | 符号付き |
| order_id | 注文ID | BIGINT | ○ | NULL | 注文起因の場合 |
| reason | 理由 | VARCHAR(255) | ○ | NULL | 手動調整時に必須 |

**インデックス**：`idx_invtx_sku_created (sku_id, created_at)`、`idx_invtx_order (order_id)`

追記のみで更新・削除は行わない。件数が増大するため、**created_at による月次パーティション**とし、24か月経過分をアーカイブする。

---

## 4. 下取り系

### 4.1 tradein_price_rule（査定基準）

| カラム名 | 論理名 | 型 | NULL | 既定 | 説明 |
|---|---|---|---|---|---|
| rule_id | 基準ID | BIGINT | × | AUTO | PK |
| model_id | 機種ID | BIGINT | × | — | FK → tradein_model |
| condition_grade | 状態グレード | VARCHAR(16) | × | — | A / B / C / D |
| unit_price | 査定単価 | INT | × | — | 円 |
| valid_from | 適用開始日 | DATE | × | — | — |
| valid_to | 適用終了日 | DATE | ○ | NULL | 現行はNULL |

**インデックス**：`idx_rule_model_valid (model_id, condition_grade, valid_from)`

改定時は既存レコードの `valid_to` を設定し、新レコードを追加する。上書き更新は行わない。過去の査定額の根拠を再現できるようにするためである。

### 4.2 appraisal（査定）

| カラム名 | 論理名 | 型 | NULL | 既定 | 説明 |
|---|---|---|---|---|---|
| appraisal_id | 査定ID | BIGINT | × | AUTO | PK |
| member_id | 会員ID | BIGINT | × | — | FK |
| model_id | 機種ID | BIGINT | × | — | FK |
| status | 状態 | VARCHAR(32) | × | — | DOC-005 5.2の9状態 |
| provisional_amount | 仮査定額 | INT | × | — | 上乗せ前 |
| bonus_amount | 上乗せ額 | INT | × | 0 | Plus会員10%（BR-09） |
| final_amount | 本査定額 | INT | ○ | NULL | 検品後に確定 |
| applied_rule_id | 適用基準ID | BIGINT | × | — | FK。算出根拠のスナップショット |
| quoted_at | 査定日時 | DATETIME(6) | × | — | — |
| quote_expires_at | 有効期限 | DATETIME(6) | × | — | quoted_at + 14日（BR-06） |
| order_id | 充当先注文ID | BIGINT | ○ | NULL | FK |
| return_due_on | 返送期限 | DATE | ○ | NULL | 商品到着日 + 14日（BR-07） |
| difference_notified_at | 差額通知日時 | DATETIME(6) | ○ | NULL | — |
| difference_due_on | 承諾期限 | DATE | ○ | NULL | 通知日 + 14日（DOC-007 4.3） |

**インデックス**：`idx_appraisal_member (member_id, status)`、`idx_appraisal_expires (status, quote_expires_at)`、`idx_appraisal_return_due (status, return_due_on)`、`idx_appraisal_order (order_id)`

期限監視バッチ（B-01、B-03、B-09）が状態＋期限日で抽出するため、それぞれ複合インデックスを張る。

`applied_rule_id` を持つことで、査定基準が改定された後も、その査定がどの基準で算出されたかを追跡できる。

### 4.3 appraisal_inspection（検品結果）

| カラム名 | 論理名 | 型 | NULL | 既定 | 説明 |
|---|---|---|---|---|---|
| inspection_id | 検品ID | BIGINT | × | AUTO | PK |
| appraisal_id | 査定ID | BIGINT | × | — | FK、UK |
| inspected_grade | 検品グレード | VARCHAR(16) | × | — | — |
| inspected_amount | 検品後金額 | INT | × | — | — |
| discrepancy_note | 相違内容 | VARCHAR(512) | ○ | NULL | 会員へ提示する |
| data_erased | データ消去済 | TINYINT(1) | × | 0 | NFR-S-15 |
| erased_at | 消去日時 | DATETIME(6) | ○ | NULL | — |
| admin_user_id | 実施者 | BIGINT | × | — | FK |

**インデックス**：`uk_inspection_appraisal (appraisal_id)`

---

## 5. 注文・決済系

### 5.1 orders（注文）

| カラム名 | 論理名 | 型 | NULL | 既定 | 説明 |
|---|---|---|---|---|---|
| order_id | 注文ID | BIGINT | × | AUTO | PK |
| order_no | 注文番号 | VARCHAR(20) | × | — | UK。会員提示用（5.2） |
| idempotency_key | 冪等キー | VARCHAR(64) | × | — | UK（DOC-007 2.6） |
| member_id | 会員ID | BIGINT | × | — | FK |
| status | 状態 | VARCHAR(32) | × | 'PROCESSING' | DOC-005 6.3の8状態 |
| subtotal_amount | 商品小計 | INT | × | 0 | — |
| shipping_fee | 送料 | INT | × | 0 | — |
| tradein_applied_amount | 下取り充当額 | INT | × | 0 | 上乗せ額を含む |
| warranty_amount | 保証料 | INT | × | 0 | — |
| total_amount | 合計 | INT | × | 0 | 請求額 |
| recipient_name_snapshot | 宛名 | VARBINARY(512) | × | — | 暗号化。DP-02 |
| shipping_address_snapshot | 配送先 | VARBINARY(1024) | × | — | 暗号化。DP-02 |
| desired_delivery_on | お届け希望日 | DATE | ○ | NULL | — |
| tradein_agreed_at | 下取り条件同意日時 | DATETIME(6) | ○ | NULL | FR-106。下取り利用時は必須 |
| ordered_at | 注文日時 | DATETIME(6) | ○ | NULL | 確定時に設定 |
| cancelled_at | キャンセル日時 | DATETIME(6) | ○ | NULL | — |
| failure_reason | 失敗理由 | VARCHAR(64) | ○ | NULL | STOCK_SHORTAGE / AUTH_FAILED 等 |
| version | バージョン | INT | × | 0 | 楽観ロック |

**インデックス**：`uk_order_no (order_no)`、`uk_order_idempotency (idempotency_key)`、`idx_order_member (member_id, ordered_at)`、`idx_order_status (status, ordered_at)`

テーブル名を `order` ではなく `orders` とするのは、`ORDER` がSQL予約語のためである。

### 5.2 注文番号の採番

| 項目 | 内容 |
|---|---|
| 形式 | `LM` + YYYYMMDD + 連番8桁（例：`LM2026081600001234`） |
| 採番方式 | 日付＋シーケンステーブルからの採番 |
| AUTO_INCREMENTを使わない理由 | 注文IDから総注文件数が推測できてしまう。また日付が含まれる方がCS対応で扱いやすい |

### 5.3 order_item（注文明細）

| カラム名 | 論理名 | 型 | NULL | 既定 | 説明 |
|---|---|---|---|---|---|
| order_item_id | 明細ID | BIGINT | × | AUTO | PK |
| order_id | 注文ID | BIGINT | × | — | FK |
| sku_id | SKU ID | BIGINT | × | — | FK |
| sku_code_snapshot | SKUコード | VARCHAR(32) | × | — | DP-02 |
| product_name_snapshot | 製品名 | VARCHAR(128) | × | — | DP-02 |
| variation_snapshot | バリエーション | VARCHAR(128) | × | — | 「256GB / スレートブルー」等 |
| unit_price_snapshot | 単価 | INT | × | — | DP-02 |
| quantity | 数量 | INT | × | 1 | — |
| serial_no | シリアル番号 | VARCHAR(64) | ○ | NULL | 出荷時に設定（5.4） |

**インデックス**：`idx_orderitem_order (order_id)`、`idx_orderitem_sku (sku_id)`

### 5.4 シリアル番号の扱い（TBD-07への回答）

保証契約は機器のシリアル番号に紐付けたいが、シリアルは出荷時にしか確定しない。一方、保証契約は注文確定と同時に登録する（BR-04）。

**方針**：`order_item.serial_no` と `warranty_contract.serial_no` をNULL許容とし、**出荷時に更新する**。保証契約の成立時点は注文確定時のままとし、シリアルは後から充足させる。

| 時点 | 保証契約 | シリアル |
|---|---|---|
| 注文確定 | 登録（状態=PENDING） | NULL |
| 出荷 | 状態=ACTIVE、開始日を設定 | 物流から連携された値を設定 |

保証開始日を出荷日とすることで、「購入したが未着の期間」が保証期間を消費しない。会員にとって不利益がない。TBD-07をクローズする。

### 5.5 payment（決済）

| カラム名 | 論理名 | 型 | NULL | 既定 | 説明 |
|---|---|---|---|---|---|
| payment_id | 決済ID | BIGINT | × | AUTO | PK |
| order_id | 注文ID | BIGINT | × | — | FK、UK |
| method | 決済手段 | VARCHAR(32) | × | — | CREDIT / CVS / CARRIER |
| installment_count | 分割回数 | INT | × | 1 | 1 / 24 / 36 |
| status | 状態 | VARCHAR(32) | × | — | PENDING / AUTHORIZED / CAPTURED / VOIDED / REFUNDED / UNKNOWN |
| provider_order_id | 決済代行取引ID | VARCHAR(64) | ○ | NULL | DP-05 |
| authorized_amount | 与信額 | INT | × | 0 | — |
| captured_amount | 売上確定額 | INT | × | 0 | — |
| refunded_amount | 返金額 | INT | × | 0 | — |
| unknown_since | 不確定開始日時 | DATETIME(6) | ○ | NULL | DOC-007 2.5 |

**インデックス**：`uk_payment_order (order_id)`、`idx_payment_status (status, unknown_since)`、`idx_payment_provider (provider_order_id)`

`UNKNOWN` 状態を明示的に持たせている点が本テーブルの要点である。DOC-007 2.5の不確定状態を、バッチ（B-10）が `status='UNKNOWN'` で抽出できる。

### 5.6 payment_transaction（決済取引履歴）

| カラム名 | 論理名 | 型 | NULL | 既定 | 説明 |
|---|---|---|---|---|---|
| transaction_id | 取引ID | BIGINT | × | AUTO | PK |
| payment_id | 決済ID | BIGINT | × | — | FK |
| transaction_type | 取引種別 | VARCHAR(32) | × | — | AUTH / CAPTURE / VOID / REFUND / INQUIRY |
| amount | 金額 | INT | × | — | — |
| provider_transaction_id | 代行側取引ID | VARCHAR(64) | ○ | NULL | 突合キー（FR-054） |
| result_code | 結果コード | VARCHAR(32) | ○ | NULL | 代行側の応答 |
| result_message | 結果メッセージ | VARCHAR(512) | ○ | NULL | — |
| executed_at | 実行日時 | DATETIME(6) | × | — | — |

**インデックス**：`idx_paytx_payment (payment_id, executed_at)`、`idx_paytx_provider (provider_transaction_id)`

追記のみ。日次突合バッチ（B-04）は `provider_transaction_id` で決済代行の明細と照合する。

### 5.7 return_request（返品）

| カラム名 | 論理名 | 型 | NULL | 既定 | 説明 |
|---|---|---|---|---|---|
| return_id | 返品ID | BIGINT | × | AUTO | PK |
| order_id | 注文ID | BIGINT | × | — | FK |
| status | 状態 | VARCHAR(32) | × | 'REQUESTED' | REQUESTED / APPROVED / REJECTED / INSPECTING / COMPLETED |
| reason_code | 理由区分 | VARCHAR(32) | × | — | CUSTOMER / DEFECT / WRONG_ITEM |
| product_refund_amount | 商品返金額 | INT | × | 0 | — |
| warranty_refund_amount | 保証料返金額 | INT | × | 0 | BR-15 |
| tradein_settlement_amount | 下取り精算額 | INT | × | 0 | BR-14 |
| return_shipping_fee | 返送費用 | INT | × | 0 | 会員都合時に控除 |
| refund_amount | 返金合計 | INT | × | 0 | DOC-007 5.1の算出結果 |
| requested_at | 申請日時 | DATETIME(6) | × | — | — |
| approved_at | 承認日時 | DATETIME(6) | ○ | NULL | — |

**インデックス**：`idx_return_order (order_id)`、`idx_return_status (status, requested_at)`

返金の内訳を個別カラムで保持する。合計のみだと、会員から問い合わせを受けた際に内訳を再現できない。

---

## 6. 保証・修理系

### 6.1 warranty_contract（保証契約）

| カラム名 | 論理名 | 型 | NULL | 既定 | 説明 |
|---|---|---|---|---|---|
| contract_id | 契約ID | BIGINT | × | AUTO | PK |
| plan_id | プランID | BIGINT | × | — | FK |
| order_item_id | 注文明細ID | BIGINT | × | — | FK、UK（BR-04） |
| member_id | 会員ID | BIGINT | × | — | FK |
| serial_no | シリアル番号 | VARCHAR(64) | ○ | NULL | 出荷時に設定（5.4） |
| status | 状態 | VARCHAR(32) | × | 'PENDING' | PENDING / ACTIVE / EXPIRED / CANCELLED |
| started_on | 開始日 | DATE | ○ | NULL | 出荷日 |
| expires_on | 満了日 | DATE | ○ | NULL | 開始日 + プラン年数 |

**インデックス**：`uk_warranty_orderitem (order_item_id)`、`idx_warranty_member (member_id, status)`

`order_item_id` にユニーク制約を張ることで、1つの購入品に保証が二重登録されないことをDB層で担保する（BR-04）。

### 6.2 warranty_usage（保証利用）

| カラム名 | 論理名 | 型 | NULL | 既定 | 説明 |
|---|---|---|---|---|---|
| usage_id | 利用ID | BIGINT | × | AUTO | PK |
| contract_id | 契約ID | BIGINT | × | — | FK |
| usage_year | 契約年度 | INT | × | — | 1起点（DOC-007 6.2） |
| repair_request_id | 修理依頼ID | BIGINT | × | — | FK |
| used_at | 利用日時 | DATETIME(6) | × | — | — |

**インデックス**：`uk_usage_contract_year_repair (contract_id, usage_year, repair_request_id)`、`idx_usage_contract_year (contract_id, usage_year)`

年間利用回数の判定は `COUNT(*) WHERE contract_id = ? AND usage_year = ?` で行う。契約側にカウンタを持たせる案もあるが、加算漏れ・二重加算のリスクがあるため、明細から都度算出する。件数が少ない（年1回上限）ため性能上の問題はない。

### 6.3 repair_request（修理依頼）

| カラム名 | 論理名 | 型 | NULL | 既定 | 説明 |
|---|---|---|---|---|---|
| repair_request_id | 修理依頼ID | BIGINT | × | AUTO | PK |
| member_id | 会員ID | BIGINT | × | — | FK |
| order_item_id | 対象機器 | BIGINT | × | — | FK（BR-17） |
| symptom_code | 症状区分 | VARCHAR(32) | × | — | — |
| symptom_detail | 症状詳細 | VARCHAR(1024) | ○ | NULL | — |
| warranty_judgement | 保証区分 | VARCHAR(32) | × | — | FREE / COPAYMENT / PAID |
| judgement_reason | 判定理由 | VARCHAR(255) | × | — | DOC-007 6.1のどの段階で決まったか |
| status | 状態 | VARCHAR(32) | × | 'REQUESTED' | — |
| pickup_scheduled_at | 集荷予定日時 | DATETIME(6) | ○ | NULL | — |

**インデックス**：`idx_repair_member (member_id, status)`、`idx_repair_orderitem (order_item_id)`

`judgement_reason` を持つのは、会員から「なぜ有償なのか」と問われた際にCS担当者が即答できるようにするためである。

---

## 7. 商品付随系

### 7.1 category（商品カテゴリ）

| カラム名 | 論理名 | 型 | NULL | 既定 | 説明 |
|---|---|---|---|---|---|
| category_id | カテゴリID | BIGINT | × | AUTO | PK |
| parent_category_id | 親カテゴリID | BIGINT | ○ | NULL | 自己参照。最上位はNULL |
| category_name | カテゴリ名 | VARCHAR(64) | × | — | — |
| category_code | カテゴリコード | VARCHAR(32) | × | — | UK |
| sort_order | 表示順 | INT | × | 0 | — |

**インデックス**：`uk_category_code (category_code)`、`idx_category_parent (parent_category_id, sort_order)`

階層は2階層（大分類・小分類）までとする。自己参照で無制限の階層を許すと、再帰クエリとパンくず生成が複雑化する割に、約126SKUの規模では利点がない。

### 7.2 product_image（製品画像）

| カラム名 | 論理名 | 型 | NULL | 既定 | 説明 |
|---|---|---|---|---|---|
| image_id | 画像ID | BIGINT | × | AUTO | PK |
| product_id | 製品ID | BIGINT | × | — | FK |
| sku_id | SKU ID | BIGINT | ○ | NULL | 色別画像の場合に設定 |
| image_path | 画像パス | VARCHAR(512) | × | — | オブジェクトストレージ上のキー |
| alt_text | 代替テキスト | VARCHAR(255) | × | — | アクセシビリティ（NFR-E-05） |
| sort_order | 表示順 | INT | × | 0 | — |

**インデックス**：`idx_image_product (product_id, sort_order)`、`idx_image_sku (sku_id)`

`sku_id` をNULL許容とすることで、製品共通の画像と色別の画像を同一テーブルで扱う。色を選択した際は `sku_id` 一致の画像を優先表示する（DOC-013 3.3）。

`alt_text` を必須としているのは、後から埋める運用にすると必ず放置されるためである。

### 7.3 product_spec（スペック項目）

| カラム名 | 論理名 | 型 | NULL | 既定 | 説明 |
|---|---|---|---|---|---|
| spec_id | スペックID | BIGINT | × | AUTO | PK |
| product_id | 製品ID | BIGINT | × | — | FK |
| spec_group | 分類 | VARCHAR(32) | × | — | ディスプレイ／カメラ／バッテリー等 |
| spec_name | 項目名 | VARCHAR(64) | × | — | — |
| spec_value | 値 | VARCHAR(255) | × | — | — |
| is_comparable | 比較対象 | TINYINT(1) | × | 0 | スペック比較（FR-006）で使用 |
| sort_order | 表示順 | INT | × | 0 | — |

**インデックス**：`idx_spec_product (product_id, spec_group, sort_order)`

項目名と値を汎用的に持つ構造とする。製品カテゴリごとにスペック項目が異なり（Phoneとイヤホンでは項目が重ならない）、固定カラムでは表現できないためである。

**代償**：値が文字列のため、数値としての範囲検索や並べ替えができない。スペック比較（FR-006）は値の並列表示のみとし、数値比較は行わない。この制約は要件（FR-006の「並列比較」）の範囲に収まっている。

### 7.4 product_compatibility（アクセサリ互換）

| カラム名 | 論理名 | 型 | NULL | 既定 | 説明 |
|---|---|---|---|---|---|
| compatibility_id | 互換ID | BIGINT | × | AUTO | PK |
| product_id | 製品ID | BIGINT | × | — | FK。本体側 |
| accessory_product_id | アクセサリ製品ID | BIGINT | × | — | FK。アクセサリ側 |
| note | 注記 | VARCHAR(255) | ○ | NULL | 「一部機能に制限あり」等 |

**インデックス**：`uk_compat (product_id, accessory_product_id)`、`idx_compat_accessory (accessory_product_id)`

本体からアクセサリを引く（SC-103）方向と、アクセサリから対応本体を引く方向の双方が必要なため、両側にインデックスを張る。

### 7.5 restock_notification（入荷通知登録）

| カラム名 | 論理名 | 型 | NULL | 既定 | 説明 |
|---|---|---|---|---|---|
| notification_id | 登録ID | BIGINT | × | AUTO | PK |
| sku_id | SKU ID | BIGINT | × | — | FK |
| member_id | 会員ID | BIGINT | × | — | FK |
| status | 状態 | VARCHAR(32) | × | 'WAITING' | WAITING / NOTIFIED / CANCELLED |
| notified_at | 通知日時 | DATETIME(6) | ○ | NULL | — |

**インデックス**：`uk_restock (sku_id, member_id, status)`、`idx_restock_sku_status (sku_id, status)`

同一会員が同一SKUに重複登録しないよう、状態を含めたユニーク制約とする。通知済みになれば再登録できる。

---

## 8. 会員付随系

### 8.1 plus_billing（Plus年会費課金履歴）

| カラム名 | 論理名 | 型 | NULL | 既定 | 説明 |
|---|---|---|---|---|---|
| billing_id | 課金ID | BIGINT | × | AUTO | PK |
| subscription_id | 契約ID | BIGINT | × | — | FK |
| billing_period | 課金対象期 | VARCHAR(7) | × | — | YYYY-MM形式 |
| amount | 金額 | INT | × | — | — |
| status | 状態 | VARCHAR(32) | × | — | SUCCESS / FAILED / RETRYING |
| provider_transaction_id | 代行側取引ID | VARCHAR(64) | ○ | NULL | — |
| billed_at | 課金日時 | DATETIME(6) | ○ | NULL | — |

**インデックス**：`uk_billing_period (subscription_id, billing_period)`

`billing_period` を含むユニーク制約により、**同一期に二重課金されないことをDB層で担保する**。更新課金バッチ（B-05）が再実行された場合の安全弁となる（BP-01）。

---

## 9. 下取り付随系

### 9.1 tradein_model（下取り対象機種）

| カラム名 | 論理名 | 型 | NULL | 既定 | 説明 |
|---|---|---|---|---|---|
| model_id | 機種ID | BIGINT | × | AUTO | PK |
| maker_name | メーカー名 | VARCHAR(64) | × | — | 自社・他社を問わない |
| model_name | 機種名 | VARCHAR(128) | × | — | — |
| capacity | 容量 | VARCHAR(16) | ○ | NULL | — |
| release_year | 発売年 | INT | ○ | NULL | 検索の絞り込みに使用 |
| is_active | 有効フラグ | TINYINT(1) | × | 1 | 対象外化した機種は0 |

**インデックス**：`idx_model_search (is_active, maker_name, model_name)`

対象外にした機種を物理削除しない。過去の査定（`appraisal.model_id`）から参照されているためである。

### 9.2 appraisal_condition（状態申告）

| カラム名 | 論理名 | 型 | NULL | 既定 | 説明 |
|---|---|---|---|---|---|
| condition_id | 申告ID | BIGINT | × | AUTO | PK |
| appraisal_id | 査定ID | BIGINT | × | — | FK |
| item_code | 申告項目 | VARCHAR(32) | × | — | EXTERIOR / SCREEN / BATTERY / ACCESSORIES |
| declared_grade | 申告グレード | VARCHAR(16) | × | — | A〜D |

**インデックス**：`uk_condition (appraisal_id, item_code)`

### 9.3 appraisal_status_history（査定状態遷移履歴）

| カラム名 | 論理名 | 型 | NULL | 既定 | 説明 |
|---|---|---|---|---|---|
| history_id | 履歴ID | BIGINT | × | AUTO | PK |
| appraisal_id | 査定ID | BIGINT | × | — | FK |
| from_status | 遷移前 | VARCHAR(32) | ○ | NULL | 初回はNULL |
| to_status | 遷移後 | VARCHAR(32) | × | — | — |
| trigger_type | 契機 | VARCHAR(32) | × | — | MEMBER / ADMIN / BATCH / SYSTEM |
| trigger_detail | 契機詳細 | VARCHAR(128) | ○ | NULL | バッチID、管理者ID等 |
| occurred_at | 発生日時 | DATETIME(6) | × | — | — |

**インデックス**：`idx_apphist (appraisal_id, occurred_at)`

`order_status_history`（10.3）、`repair_status_history`（11.3）も同一構造とする。状態遷移の履歴は共通の型で扱い、テーブルごとに構造を変えない。

`trigger_type` を持つことで、「誰が状態を変えたか」を追跡できる。バッチによる自動遷移と管理者の手動操作を区別できないと、障害調査で原因を切り分けられない。

---

## 10. 注文付随系

### 10.1 cart（カート）

| カラム名 | 論理名 | 型 | NULL | 既定 | 説明 |
|---|---|---|---|---|---|
| cart_id | カートID | BIGINT | × | AUTO | PK |
| member_id | 会員ID | BIGINT | × | — | FK、UK |
| appraisal_id | 下取り査定ID | BIGINT | ○ | NULL | FK。カート単位で1件 |
| last_active_at | 最終操作日時 | DATETIME(6) | × | — | 滞留カートの分析に使用 |

**インデックス**：`uk_cart_member (member_id)`

会員1名につきカートは1つとする。複数カートの保持は要件にない（FR-024）。

**カートを物理削除しない**。注文確定時は明細（`cart_item`）を削除し、カート自体は残す。削除と再作成を繰り返すとIDが枯渇に向かうほか、`last_active_at` による行動分析ができなくなる。

### 10.2 cart_item（カート明細）

| カラム名 | 論理名 | 型 | NULL | 既定 | 説明 |
|---|---|---|---|---|---|
| cart_item_id | 明細ID | BIGINT | × | AUTO | PK |
| cart_id | カートID | BIGINT | × | — | FK |
| sku_id | SKU ID | BIGINT | × | — | FK |
| quantity | 数量 | INT | × | 1 | 1〜99 |
| warranty_plan_id | 保証プランID | BIGINT | ○ | NULL | Care付帯選択時 |
| added_at | 追加日時 | DATETIME(6) | × | — | — |

**インデックス**：`uk_cartitem (cart_id, sku_id)`

**価格をカート明細に持たない。** 表示時にSKUマスタから都度取得する。カート滞留中に価格改定があった場合、改定後の価格で購入されるべきであり、カート投入時点の価格を保証する要件はない。スナップショットを取るのは注文確定時（`order_item`）である（DP-02）。

### 10.3 order_status_history（注文状態遷移履歴）

構造は 9.3 と同一。`appraisal_id` を `order_id` に読み替える。

**インデックス**：`idx_ordhist (order_id, occurred_at)`

### 10.4 shipment（出荷）

| カラム名 | 論理名 | 型 | NULL | 既定 | 説明 |
|---|---|---|---|---|---|
| shipment_id | 出荷ID | BIGINT | × | AUTO | PK |
| order_id | 注文ID | BIGINT | × | — | FK |
| tracking_no | 送り状番号 | VARCHAR(32) | ○ | NULL | 発行後に設定 |
| carrier_code | 配送業者コード | VARCHAR(16) | × | — | — |
| status | 状態 | VARCHAR(32) | × | 'PREPARING' | PREPARING / SHIPPED / DELIVERED / HELD |
| includes_return_kit | 返送キット同梱 | TINYINT(1) | × | 0 | 下取りあり時（FR-066） |
| shipped_at | 出荷日時 | DATETIME(6) | ○ | NULL | — |
| delivered_at | 配達日時 | DATETIME(6) | ○ | NULL | 返品期限の起算日（BR-11） |
| hold_reason | 保留理由 | VARCHAR(255) | ○ | NULL | 送り状発行失敗時（IF-06） |

**インデックス**：`idx_shipment_order (order_id)`、`idx_shipment_tracking (tracking_no)`、`idx_shipment_status (status)`

**注文に対して複数の出荷を許す**（1対多）。在庫状況により分割出荷が発生しうるためである。1対1に固定すると、後から分割出荷に対応できない。

`delivered_at` は返品可能期間（BR-11）と下取り返送期限（BR-07）の起算日となる。配送業者APIから取得できない場合に備え、管理機能から手動設定できることとする。

### 10.5 return_item（返品明細）

| カラム名 | 論理名 | 型 | NULL | 既定 | 説明 |
|---|---|---|---|---|---|
| return_item_id | 返品明細ID | BIGINT | × | AUTO | PK |
| return_id | 返品ID | BIGINT | × | — | FK |
| order_item_id | 注文明細ID | BIGINT | × | — | FK |
| quantity | 返品数量 | INT | × | 1 | — |
| inspection_result | 検品結果 | VARCHAR(32) | ○ | NULL | UNUSED / USED / DAMAGED |
| restocked | 在庫戻入済 | TINYINT(1) | × | 0 | FR-058 |

**インデックス**：`uk_returnitem (return_id, order_item_id)`

明細単位で返品を扱う。注文に複数商品が含まれる場合、一部のみの返品が発生するためである。

---

## 11. 保証・修理付随系

### 11.1 warranty_plan（保証プラン）

| カラム名 | 論理名 | 型 | NULL | 既定 | 説明 |
|---|---|---|---|---|---|
| plan_id | プランID | BIGINT | × | AUTO | PK |
| plan_name | プラン名 | VARCHAR(64) | × | — | Lumina Care 2年／3年 |
| term_years | 保証年数 | INT | × | — | 2 または 3 |
| price | 保証料 | INT | × | — | — |
| annual_usage_limit | 年間利用上限 | INT | × | 1 | BR-18 |
| copayment_amount | 自己負担額 | INT | × | — | 低額修理時の負担額 |
| target_series | 対象シリーズ | VARCHAR(128) | × | — | カンマ区切り。PHONE,BOOK等 |
| is_active | 有効フラグ | TINYINT(1) | × | 1 | — |

**インデックス**：`idx_plan_active (is_active)`

`price` と `copayment_amount` を改定した場合、既存契約には影響しない。契約時の条件は `warranty_contract` から `plan_id` で参照するため、**プランの改定時は新プランを追加し、旧プランを `is_active=0` とする**。上書き更新は行わない（`tradein_price_rule` と同じ方針）。

### 11.2 repair_estimate（修理見積）

| カラム名 | 論理名 | 型 | NULL | 既定 | 説明 |
|---|---|---|---|---|---|
| estimate_id | 見積ID | BIGINT | × | AUTO | PK |
| repair_request_id | 修理依頼ID | BIGINT | × | — | FK、UK |
| diagnosis_code | 診断コード | VARCHAR(32) | × | — | — |
| diagnosis_detail | 診断内容 | VARCHAR(1024) | ○ | NULL | 会員へ提示 |
| revised_judgement | 修正後の保証区分 | VARCHAR(32) | × | — | FREE / COPAYMENT / PAID |
| estimated_amount | 見積金額 | INT | × | 0 | — |
| approval_status | 承認状態 | VARCHAR(32) | × | 'PENDING' | PENDING / APPROVED / REJECTED |
| approval_due_on | 回答期限 | DATE | × | — | 提示から14日 |
| approved_at | 回答日時 | DATETIME(6) | ○ | NULL | — |

**インデックス**：`uk_estimate_repair (repair_request_id)`、`idx_estimate_due (approval_status, approval_due_on)`

`revised_judgement` を保持することで、事前判定（`repair_request.warranty_judgement`）との差分を後から確認できる。事前判定の精度を評価する材料となる。

`approval_due_on` を設けたのは、差額承諾（DOC-007 4.3）と同じ理由による。回答がないまま機器を預かり続ける状態を作らない。

### 11.3 repair_status_history（修理進捗履歴）

構造は 9.3 と同一。`appraisal_id` を `repair_request_id` に読み替える。

**インデックス**：`idx_rprhist (repair_request_id, occurred_at)`

---

## 12. 予約系

### 12.1 showroom（ショールーム）

| カラム名 | 論理名 | 型 | NULL | 既定 | 説明 |
|---|---|---|---|---|---|
| showroom_id | 店舗ID | BIGINT | × | AUTO | PK |
| showroom_name | 店舗名 | VARCHAR(64) | × | — | — |
| postal_code | 郵便番号 | VARCHAR(8) | × | — | — |
| address | 住所 | VARCHAR(255) | × | — | 店舗住所のため暗号化しない |
| capacity_per_slot | 枠あたり定員 | INT | × | 4 | — |
| is_active | 有効フラグ | TINYINT(1) | × | 1 | — |

### 12.2 showroom_slot（予約枠）

| カラム名 | 論理名 | 型 | NULL | 既定 | 説明 |
|---|---|---|---|---|---|
| slot_id | 枠ID | BIGINT | × | AUTO | PK |
| showroom_id | 店舗ID | BIGINT | × | — | FK |
| slot_date | 対象日 | DATE | × | — | — |
| start_time | 開始時刻 | TIME | × | — | — |
| capacity | 定員 | INT | × | — | 店舗既定値を複製 |
| reserved_count | 予約済数 | INT | × | 0 | — |

**インデックス**：`uk_slot (showroom_id, slot_date, start_time)`
**制約**：`reserved_count <= capacity`（CHECK制約）

CHECK制約により、**定員超過の予約をDB層で防ぐ**。アプリケーション側の判定と競合した場合の最後の砦となる。在庫バケットの `available_quantity >= 0`（3.4）と同じ考え方である。

### 12.3 reservation（予約）

| カラム名 | 論理名 | 型 | NULL | 既定 | 説明 |
|---|---|---|---|---|---|
| reservation_id | 予約ID | BIGINT | × | AUTO | PK |
| slot_id | 枠ID | BIGINT | × | — | FK |
| member_id | 会員ID | BIGINT | × | — | FK |
| interested_products | 体験希望製品 | VARCHAR(255) | ○ | NULL | カンマ区切りの製品ID |
| status | 状態 | VARCHAR(32) | × | 'RESERVED' | RESERVED / CANCELLED / VISITED / NO_SHOW |
| cancelled_at | 取消日時 | DATETIME(6) | ○ | NULL | — |

**インデックス**：`uk_reservation (slot_id, member_id, status)`、`idx_reservation_member (member_id, status)`

同一枠への重複予約を防ぐため、状態を含めたユニーク制約とする（`restock_notification` と同じ方針）。

---

## 13. 管理・運用系

### 13.1 admin_user（管理者）

| カラム名 | 論理名 | 型 | NULL | 既定 | 説明 |
|---|---|---|---|---|---|
| admin_user_id | 管理者ID | BIGINT | × | AUTO | PK |
| login_id | ログインID | VARCHAR(64) | × | — | UK |
| password_hash | パスワードハッシュ | VARCHAR(255) | × | — | bcrypt |
| display_name | 表示名 | VARCHAR(64) | × | — | — |
| role_id | ロールID | BIGINT | × | — | FK |
| mfa_secret | 二要素認証シークレット | VARBINARY(256) | ○ | NULL | 暗号化（NFR-S-05） |
| mfa_enabled | 二要素認証有効 | TINYINT(1) | × | 0 | — |
| login_failure_count | 失敗回数 | INT | × | 0 | — |
| locked_until | ロック解除日時 | DATETIME(6) | ○ | NULL | — |
| is_active | 有効フラグ | TINYINT(1) | × | 1 | 退職時は0 |

**インデックス**：`uk_admin_login (login_id)`

**管理者アカウントを物理削除しない。** 監査ログ（`audit_log.admin_user_id`）から参照されるため、退職者のアカウントも参照可能な状態で残す必要がある。無効化のみ行う。

### 13.2 role（ロール）

| カラム名 | 論理名 | 型 | NULL | 既定 | 説明 |
|---|---|---|---|---|---|
| role_id | ロールID | BIGINT | × | AUTO | PK |
| role_name | ロール名 | VARCHAR(64) | × | — | CS担当者／商品担当者／システム管理者 |
| permissions | 権限定義 | JSON | × | — | 機能IDと操作種別の配列 |
| is_system | システム定義 | TINYINT(1) | × | 0 | 1のロールは削除・変更不可 |

**インデックス**：`uk_role_name (role_name)`

権限をJSON型で保持する。機能が追加されるたびにカラムを増やす設計では、DDL変更が頻発するためである。JSONの構造は次のとおり。

```json
{
  "SC-321": ["VIEW"],
  "SC-322": ["VIEW", "UPDATE"],
  "SC-352": ["VIEW", "REVEAL_PII"]
}
```

`is_system=1` のロールを変更不可とするのは、システム管理者ロールの権限を誤って削除し、誰も権限を戻せなくなる事故を防ぐためである。

### 13.3 audit_log（監査ログ）

| カラム名 | 論理名 | 型 | NULL | 既定 | 説明 |
|---|---|---|---|---|---|
| audit_log_id | 監査ログID | BIGINT | × | AUTO | PK |
| admin_user_id | 管理者ID | BIGINT | ○ | NULL | システム処理時はNULL |
| action_type | 操作種別 | VARCHAR(32) | × | — | DOC-010 8章の7種 |
| target_type | 対象種別 | VARCHAR(32) | × | — | ORDER / MEMBER / SKU 等 |
| target_id | 対象ID | VARCHAR(64) | × | — | — |
| before_value | 変更前 | JSON | ○ | NULL | 変更操作時のみ |
| after_value | 変更後 | JSON | ○ | NULL | 同上 |
| reason_code | 理由区分 | VARCHAR(32) | ○ | NULL | PII_REVEAL時は必須 |
| note | 備考 | VARCHAR(512) | ○ | NULL | — |
| client_ip | 接続元IP | VARCHAR(45) | × | — | IPv6を考慮し45桁 |
| request_id | リクエストID | VARCHAR(64) | × | — | ログ基盤との突合キー |
| occurred_at | 発生日時 | DATETIME(6) | × | — | — |

**インデックス**：`idx_audit_admin (admin_user_id, occurred_at)`、`idx_audit_target (target_type, target_id)`、`idx_audit_action (action_type, occurred_at)`

**UPDATE・DELETEを許可しない。** アプリケーションが使用するDBユーザーには、本テーブルに対するINSERTとSELECTのみを付与する。ログ基盤への二重出力（DOC-010 5.1）と併せ、改ざん耐性を二重に確保する。

月次パーティションとし、1年経過分をアーカイブする（NFR-O-06）。

### 13.4 notification_template（通知テンプレート）

| カラム名 | 論理名 | 型 | NULL | 既定 | 説明 |
|---|---|---|---|---|---|
| template_id | テンプレートID | BIGINT | × | AUTO | PK |
| template_code | テンプレートコード | VARCHAR(32) | × | — | UK。ORDER_CONFIRM 等 |
| channel | 配信手段 | VARCHAR(16) | × | 'EMAIL' | 将来のSMS対応を考慮 |
| subject | 件名 | VARCHAR(255) | × | — | — |
| body | 本文 | TEXT | × | — | 差込変数を含む |
| version | 版数 | INT | × | 1 | 改定のたびに増分 |
| is_active | 有効フラグ | TINYINT(1) | × | 1 | — |

**インデックス**：`uk_template (template_code, version)`

**改定時は新バージョンを追加し、旧版を残す。** 過去に送信した通知の文面を後から再現できないと、「そのような案内は受けていない」という問い合わせに答えられない。

### 13.5 notification_log（通知送信履歴）

| カラム名 | 論理名 | 型 | NULL | 既定 | 説明 |
|---|---|---|---|---|---|
| notification_log_id | 送信履歴ID | BIGINT | × | AUTO | PK |
| template_id | テンプレートID | BIGINT | × | — | FK。送信時点の版 |
| member_id | 会員ID | BIGINT | × | — | FK |
| idempotency_key | 冪等キー | VARCHAR(128) | × | — | UK |
| channel | 配信手段 | VARCHAR(16) | × | — | — |
| recipient_masked | 宛先（マスク） | VARCHAR(255) | × | — | `a***@example.com` 形式 |
| status | 状態 | VARCHAR(32) | × | 'QUEUED' | QUEUED / SENT / FAILED / BOUNCED |
| retry_count | 再送回数 | INT | × | 0 | 上限5回（IF-09） |
| sent_at | 送信日時 | DATETIME(6) | ○ | NULL | — |
| error_detail | エラー内容 | VARCHAR(512) | ○ | NULL | — |

**インデックス**：`uk_notification_idem (idempotency_key)`、`idx_notification_member (member_id, sent_at)`、`idx_notification_status (status, retry_count)`

`idempotency_key` は「対象種別＋対象ID＋テンプレートコード」から生成する（例：`ORDER:LM2026081600001234:ORDER_CONFIRM`）。**バッチの再実行時に同じ通知を重複送信しないための担保である**（BP-01）。

宛先はマスクして保持する。ログに平文のメールアドレスを残さない方針（DOC-010 6.2）と揃える。会員IDから実アドレスは引けるため、調査上の支障はない。

90日で削除する。

### 13.6 batch_execution（バッチ実行管理）

DOC-010 9.1 に対応する。

| カラム名 | 論理名 | 型 | NULL | 既定 | 説明 |
|---|---|---|---|---|---|
| execution_id | 実行ID | BIGINT | × | AUTO | PK |
| batch_id | バッチID | VARCHAR(16) | × | — | B-01 等 |
| status | 状態 | VARCHAR(32) | × | 'RUNNING' | RUNNING / SUCCESS / FAILED / ABORTED |
| running_lock | 実行中ロック | VARCHAR(16) | ○ | 生成列 | 13.7参照 |
| dry_run | ドライラン | TINYINT(1) | × | 0 | BP-06 |
| target_count | 対象件数 | INT | × | 0 | — |
| success_count | 成功件数 | INT | × | 0 | — |
| failure_count | 失敗件数 | INT | × | 0 | — |
| started_at | 開始日時 | DATETIME(6) | × | — | — |
| finished_at | 終了日時 | DATETIME(6) | ○ | NULL | — |
| error_summary | エラー概要 | VARCHAR(1024) | ○ | NULL | — |

**インデックス**：`uk_batch_running (batch_id, running_lock)`、`idx_batch_started (batch_id, started_at)`

### 13.7 多重起動防止の実装（DOC-010 9.1）

MySQL 8.0には部分ユニークインデックス（条件付きの一意制約）が存在しない。そのため、生成列を用いて実現する。

```sql
running_lock VARCHAR(16)
  GENERATED ALWAYS AS (CASE WHEN status = 'RUNNING' THEN batch_id ELSE NULL END) STORED,
UNIQUE KEY uk_batch_running (batch_id, running_lock)
```

ユニークインデックスにおいてNULLは重複とみなされないため、**RUNNING状態のレコードのみが一意制約の対象となる**。同一バッチが二重起動された場合、2件目のINSERTが一意制約違反で失敗し、起動が中止される。終了後は `status` が変わり `running_lock` がNULLになるため、次回の実行は妨げられない。

アプリケーション側のロック機構に頼らず、DB層で担保する方式とした。バッチが複数サーバから起動されうる構成（DOC-011）では、アプリケーション内のロックでは防げないためである。

---

## 14. 定義状況

| 分類 | テーブル数 |
|---|---|
| 会員系 | 4 |
| 商品・在庫系 | 10 |
| 下取り系 | 6 |
| 注文・決済系 | 10 |
| 保証・修理系 | 6 |
| 予約系 | 3 |
| 管理・運用系 | 6 |
| **合計** | **45** |

**全45テーブルの定義を完了した。** 版数1.1までで19テーブル、本版で26テーブルを追加した。

---

## 15. インデックス設計の方針

| 方針 | 内容 |
|---|---|
| 外部キー | 全てにインデックスを張る。MySQLでは自動作成されるが明示する |
| 状態＋日時 | バッチの抽出条件となる組合せに複合インデックスを張る |
| カーディナリティ | 選択性の高いカラムを複合インデックスの先頭に置く |
| 過剰な付与を避ける | 更新頻度の高い `inventory_bucket` には必要最小限のみ |
| 全文検索 | 製品名の検索は当面LIKE前方一致とし、全文検索エンジンは導入しない |

---

## 16. パーティション・アーカイブ

| テーブル | 方針 |
|---|---|
| inventory_transaction | created_at で月次パーティション。24か月経過分をアーカイブ |
| payment_transaction | 同上。会計監査対応のため7年保管 |
| audit_log | 1年保管（NFR-O-06）。ログ基盤への出力と併用（TBD-06） |
| notification_log | 90日保管 |
| orders / order_item | パーティションしない。5年で165万件は単一テーブルで扱える規模 |

---

## 17. 積み残し

| ID | 項目 | 状況 |
|---|---|---|
| TBD-02 | 分割払い契約中の返品時の精算方法 | **未解決。** 決済代行の仕様確認が必要 |
| TBD-06 | 監査ログの保管先 | 未解決。DB内保管とログ基盤の併用を想定 |
| TBD-08 | 暗号化カラムに対する検索 | 部分解決。会員検索はメールのハッシュ検索で対応するが、氏名・電話での検索は未対応 |
| TBD-12 | 不確定決済の照会回数と間隔 | 未解決 |

### 17.1 クローズした項目

| ID | 内容 | 結論 |
|---|---|---|
| TBD-01 | コンビニ決済の在庫引当 | SKU属性で可否制御。可のSKUは引当あり・3日で解放（3.6） |
| TBD-05 | 在庫バケットの分割数 | 通常8、発売直後の主力SKUは32（3.5） |
| TBD-07 | シリアル番号の確定タイミング | 出荷時に更新。保証開始日も出荷日とする（5.4） |

---

## 改訂履歴

| 版数 | 日付 | 内容 |
|---|---|---|
| 1.0 | 2026-08-16 | 初版作成。主要19テーブルを定義 |
| 1.1 | 2026-08-16 | 未定義テーブル一覧の欠落を補正（ISS-04）。batch_execution を追加（ISS-05）。orders.tradein_agreed_at を追加（ISS-06） |
| 1.2 | 2026-08-16 | 残り26テーブルを定義し、全45テーブルの定義を完了 |
