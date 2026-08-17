# ER図・データモデル設計書

**文書ID**: DOC-005
**版数**: 1.1（ドラフト）
**工程**: 基本設計
**前提文書**: DOC-000〜DOC-004
**位置づけ**: 機能要件（DOC-003）を実現するデータ構造を定義する。物理的な型・制約は詳細設計（テーブル定義書）で確定する。

> 図はMermaid記法（erDiagram）で記述している。

---

## 1. 設計方針

| ID | 方針 | 理由 |
|---|---|---|
| DP-01 | 第3正規形を基本とする。性能上の必要がある箇所のみ意図的に非正規化し、理由を明記する | 保守性の確保 |
| DP-02 | 取引時点の値（価格、査定額、送料）は取引レコードにスナップショットとして保持する | マスタ改定後も過去取引を正しく再現するため |
| DP-03 | 状態を持つエンティティは、現在値を本体に持ち、遷移を履歴テーブルに記録する | 障害調査と監査（NFR-S-14）のため |
| DP-04 | 会員・注文は物理削除せず論理削除とする | 会計・法定保存への対応 |
| DP-05 | 外部システムのID（決済ID、送り状番号）は自社側の識別子と別に保持する | 突合（FR-054）のため |
| DP-06 | 金額は整数型（円単位）で保持する | 丸め誤差の排除 |

---

## 2. サブジェクトエリア

| 区分 | 主なエンティティ | 対応機能領域 |
|---|---|---|
| SA-1 会員 | 会員、配送先、Plus契約 | F-02, F-03 |
| SA-2 商品・在庫 | 商品、SKU、在庫、在庫バケット、入荷通知 | F-01, F-08 |
| SA-3 下取り | 査定、査定基準、下取り対象機種 | F-05 |
| SA-4 注文・決済 | カート、注文、注文明細、決済、決済取引、配送、返品 | F-04, F-06, F-07, F-09, F-10 |
| SA-5 保証・修理 | 保証プラン、保証契約、保証利用、修理依頼、修理見積 | F-11, F-12 |
| SA-6 予約・管理 | ショールーム、予約、管理者、ロール、監査ログ、通知 | F-13, F-14, F-15 |

---

## 3. SA-1 会員

```mermaid
erDiagram
    MEMBER ||--o{ MEMBER_ADDRESS : "配送先を持つ"
    MEMBER ||--o| PLUS_SUBSCRIPTION : "Plus契約を持つ"
    PLUS_SUBSCRIPTION ||--o{ PLUS_BILLING : "課金履歴を持つ"
    MEMBER {
        bigint member_id PK
        string email UK
        string password_hash
        string name_encrypted
        string phone_encrypted
        string member_rank
        datetime withdrawn_at
    }
    MEMBER_ADDRESS {
        bigint address_id PK
        bigint member_id FK
        string postal_code
        string address_encrypted
        boolean is_default
    }
    PLUS_SUBSCRIPTION {
        bigint subscription_id PK
        bigint member_id FK
        string status
        date started_on
        date next_renewal_on
        date cancelled_on
    }
    PLUS_BILLING {
        bigint billing_id PK
        bigint subscription_id FK
        int amount
        string payment_id
        datetime billed_at
    }
```

### 3.1 補足

- `member_rank` は一般／Plusを保持する。特典判定（FR-020）で参照する。`PLUS_SUBSCRIPTION` から都度導出することも可能だが、注文処理のたびに結合が発生するため意図的に冗長化した（DP-01の例外）。同期はPlus申込・解約・失効の各処理で行う。
- 氏名・住所・電話番号は暗号化カラムとする（NFR-S-08）。

---

## 4. SA-2 商品・在庫

```mermaid
erDiagram
    CATEGORY ||--o{ PRODUCT : "分類する"
    PRODUCT ||--o{ SKU : "バリエーションを持つ"
    PRODUCT ||--o{ PRODUCT_IMAGE : "画像を持つ"
    PRODUCT ||--o{ PRODUCT_SPEC : "スペックを持つ"
    PRODUCT ||--o{ PRODUCT_COMPATIBILITY : "互換元"
    SKU ||--|| INVENTORY : "在庫を持つ"
    INVENTORY ||--o{ INVENTORY_BUCKET : "分割在庫を持つ"
    SKU ||--o{ INVENTORY_TRANSACTION : "在庫増減を記録"
    SKU ||--o{ RESTOCK_NOTIFICATION : "入荷通知を受ける"
    PRODUCT {
        bigint product_id PK
        bigint category_id FK
        string product_name
        string series_code
        string status
        datetime published_at
    }
    SKU {
        bigint sku_id PK
        bigint product_id FK
        string sku_code UK
        string capacity
        string color
        string memory
        int price
        string status
    }
    INVENTORY {
        bigint sku_id PK
        int total_quantity
        int reserved_quantity
        int low_stock_threshold
        int bucket_count
    }
    INVENTORY_BUCKET {
        bigint bucket_id PK
        bigint sku_id FK
        int bucket_no
        int available_quantity
    }
    INVENTORY_TRANSACTION {
        bigint transaction_id PK
        bigint sku_id FK
        string transaction_type
        int quantity
        bigint order_id FK
        datetime created_at
    }
```

### 4.1 商品とSKUの分離（DP-01）

DOC-000 3.6のとおり、1製品が容量×色×メモリで最大24通りのSKUを持つ。価格・在庫・SKUコードはSKU単位、製品名・説明・画像は製品単位で管理する。製品テーブルに色や容量のカラムを持たせる設計は、SKU数の増加に対応できないため採用しない。

### 4.2 在庫の分割管理（NFR-P-09対応）

DOC-004 4.3で第一候補とした分割管理を、`INVENTORY_BUCKET` として構造化した。

| テーブル | 役割 |
|---|---|
| `INVENTORY` | SKU単位の総在庫数と引当済数。表示・集計に用いる |
| `INVENTORY_BUCKET` | 総在庫を `bucket_count` 個に分割した実引当対象。引当時はいずれか1件をロックする |
| `INVENTORY_TRANSACTION` | 引当・解放・戻入・調整の全増減を記録する追記型テーブル |

引当時は分割レコードのいずれかを選択してロックするため、ロック競合が `bucket_count` 分の1に分散する。`INVENTORY.total_quantity` との整合はバッチで検証する（TBD-05で分割数を決定）。

### 4.3 在庫増減の追記記録

`INVENTORY_TRANSACTION` を設けることで、在庫数の現在値が誤った場合に、どの操作で狂ったかを追跡できる。NFR-O-14（不整合の手動補正）の前提となる。

---

## 5. SA-3 下取り

```mermaid
erDiagram
    TRADEIN_MODEL ||--o{ TRADEIN_PRICE_RULE : "査定単価を持つ"
    TRADEIN_MODEL ||--o{ APPRAISAL : "査定対象となる"
    MEMBER ||--o{ APPRAISAL : "査定を申し込む"
    APPRAISAL ||--o{ APPRAISAL_CONDITION : "状態申告を持つ"
    APPRAISAL ||--o| APPRAISAL_INSPECTION : "検品結果を持つ"
    APPRAISAL ||--o{ APPRAISAL_STATUS_HISTORY : "状態遷移を記録"
    ORDER ||--o| APPRAISAL : "充当する"
    TRADEIN_MODEL {
        bigint model_id PK
        string maker_name
        string model_name
        string capacity
        boolean is_active
    }
    TRADEIN_PRICE_RULE {
        bigint rule_id PK
        bigint model_id FK
        string condition_grade
        int unit_price
        date valid_from
        date valid_to
    }
    APPRAISAL {
        bigint appraisal_id PK
        bigint member_id FK
        bigint model_id FK
        string status
        int provisional_amount
        int final_amount
        int bonus_amount
        datetime quoted_at
        datetime quote_expires_at
        date return_due_on
        bigint order_id FK
    }
    APPRAISAL_CONDITION {
        bigint condition_id PK
        bigint appraisal_id FK
        string item_code
        string declared_grade
    }
    APPRAISAL_INSPECTION {
        bigint inspection_id PK
        bigint appraisal_id FK
        string inspected_grade
        int inspected_amount
        boolean data_erased
        datetime erased_at
        bigint admin_user_id FK
    }
```

### 5.1 仮査定額と本査定額の二重保持

`provisional_amount`（仮査定額）と `final_amount`（本査定額）を別カラムで保持する。BR-08により、両者が乖離した場合は会員の承諾を経て精算するため、乖離幅を後から参照できる必要がある。上書きしてしまうと差額の根拠が失われる。

`bonus_amount` はPlus会員の10%上乗せ分（BR-09）。上乗せは会員ランクの変動に影響されないよう、査定時点の金額をスナップショットとして保持する（DP-02）。

### 5.2 査定のステータス遷移

| ステータス | 意味 | 遷移先 |
|---|---|---|
| 仮査定済 | 査定額を提示済み、未充当 | 充当済 / 期限切れ |
| 期限切れ | 有効期限を超過（BR-06） | 再査定で新レコード生成 |
| 充当済 | 注文に紐付いた | 返送待ち |
| 返送待ち | 商品発送済、旧機種の返送待ち | 返送中 / 返送期限超過 |
| 返送期限超過 | 期限内に未着（BR-07） | 充当額請求済 |
| 検品中 | 現物到着、検品作業中 | 本査定済 / 差額通知中 |
| 差額通知中 | 申告と相違、会員の承諾待ち（BR-08） | 本査定済 / 返却 |
| 本査定済 | 査定確定 | 完了 |
| 返却 | 会員が非承諾、機種を返送 | 完了 |

### 5.3 データ消去記録（NFR-S-15）

`APPRAISAL_INSPECTION.data_erased` と `erased_at`、および実施者（`admin_user_id`）を保持する。消去したという事実を後から証明できる構造にした。

---

## 6. SA-4 注文・決済

```mermaid
erDiagram
    MEMBER ||--o| CART : "カートを持つ"
    CART ||--o{ CART_ITEM : "明細を持つ"
    MEMBER ||--o{ ORDER : "注文する"
    ORDER ||--|{ ORDER_ITEM : "明細を持つ"
    ORDER ||--o{ ORDER_STATUS_HISTORY : "状態遷移を記録"
    ORDER ||--|| PAYMENT : "決済を持つ"
    PAYMENT ||--o{ PAYMENT_TRANSACTION : "取引を記録"
    ORDER ||--o{ SHIPMENT : "出荷される"
    ORDER ||--o{ RETURN_REQUEST : "返品される"
    RETURN_REQUEST ||--|{ RETURN_ITEM : "返品明細を持つ"
    SKU ||--o{ ORDER_ITEM : "注文される"
    ORDER {
        bigint order_id PK
        string order_no UK
        bigint member_id FK
        string status
        int subtotal_amount
        int shipping_fee
        int tradein_applied_amount
        int total_amount
        string shipping_address_snapshot
        date desired_delivery_on
        datetime ordered_at
    }
    ORDER_ITEM {
        bigint order_item_id PK
        bigint order_id FK
        bigint sku_id FK
        string sku_name_snapshot
        int unit_price_snapshot
        int quantity
    }
    PAYMENT {
        bigint payment_id PK
        bigint order_id FK
        string method
        int installment_count
        string status
        string provider_order_id
        int authorized_amount
        int captured_amount
        int refunded_amount
    }
    PAYMENT_TRANSACTION {
        bigint transaction_id PK
        bigint payment_id FK
        string transaction_type
        int amount
        string provider_transaction_id
        string result_code
        datetime executed_at
    }
    SHIPMENT {
        bigint shipment_id PK
        bigint order_id FK
        string tracking_no
        boolean includes_return_kit
        datetime shipped_at
    }
    RETURN_REQUEST {
        bigint return_id PK
        bigint order_id FK
        string status
        string reason_code
        int refund_amount
        int tradein_settlement_amount
        datetime requested_at
        datetime approved_at
    }
```

### 6.1 注文明細へのスナップショット（DP-02）

`ORDER_ITEM` に `unit_price_snapshot` と `sku_name_snapshot` を持つ。価格改定（FR-094）後にSKUマスタを参照すると、過去の注文金額が変わってしまう。配送先も同様に、会員が住所を変更した後でも当時の配送先を再現できるよう `ORDER.shipping_address_snapshot` に保持する。

### 6.2 決済を2階層にした理由

| テーブル | 役割 |
|---|---|
| `PAYMENT` | 注文に対する決済の現在状態。与信額・売上確定額・返金額の累計を持つ |
| `PAYMENT_TRANSACTION` | 与信・売上確定・与信取消・返金の1回ごとの実行記録 |

BR-03により与信と売上確定が時間的に分離し、さらに返品時には返金が加わる。1テーブルで表現すると状態の上書きが発生し、決済代行との突合（FR-054）ができなくなる。取引を追記型にすることで、外部システムの取引明細と1対1で照合できる。

### 6.3 注文のステータス遷移

| ステータス | 意味 | 主な遷移先 |
|---|---|---|
| 処理中 | 確定処理の実行中（引当・与信） | 確定済 / 失敗 |
| 失敗 | 引当または与信が失敗（BR-02によりロールバック済） | — |
| 確定済 | 注文成立、出荷待ち | 出荷済 / キャンセル済 |
| キャンセル済 | 出荷前に取消（BR-12） | — |
| 出荷済 | 発送完了、売上確定済 | 完了 / 返品受付中 |
| 返品受付中 | 返品申請が承認された | 返品完了 / 完了 |
| 返品完了 | 返金処理まで完了 | — |
| 完了 | 返品可能期間を経過 | — |

### 6.4 返品と下取りの交差（BR-14）

`RETURN_REQUEST.tradein_settlement_amount` に、下取り品の精算額を保持する。検品完了前の返品では査定を取り消して0円、検品完了後は本査定額を返金額に加算する。返金額と分けて保持することで、精算の内訳を会員に提示できる。

---

## 7. SA-5 保証・修理

```mermaid
erDiagram
    WARRANTY_PLAN ||--o{ WARRANTY_CONTRACT : "契約される"
    ORDER_ITEM ||--o| WARRANTY_CONTRACT : "保証を付帯する"
    MEMBER ||--o{ WARRANTY_CONTRACT : "保有する"
    WARRANTY_CONTRACT ||--o{ WARRANTY_USAGE : "利用される"
    MEMBER ||--o{ REPAIR_REQUEST : "修理を申し込む"
    ORDER_ITEM ||--o{ REPAIR_REQUEST : "対象機器"
    REPAIR_REQUEST ||--o| REPAIR_ESTIMATE : "見積を持つ"
    REPAIR_REQUEST ||--o{ REPAIR_STATUS_HISTORY : "進捗を記録"
    REPAIR_REQUEST ||--o| WARRANTY_USAGE : "保証を消費する"
    WARRANTY_PLAN {
        bigint plan_id PK
        string plan_name
        int term_years
        int price
        int annual_usage_limit
        int copayment_amount
    }
    WARRANTY_CONTRACT {
        bigint contract_id PK
        bigint plan_id FK
        bigint order_item_id FK
        bigint member_id FK
        string serial_no
        date started_on
        date expires_on
        string status
    }
    WARRANTY_USAGE {
        bigint usage_id PK
        bigint contract_id FK
        int usage_year
        bigint repair_request_id FK
        datetime used_at
    }
    REPAIR_REQUEST {
        bigint repair_request_id PK
        bigint member_id FK
        bigint order_item_id FK
        string symptom_code
        string symptom_detail
        string warranty_judgement
        string status
        datetime pickup_scheduled_at
    }
    REPAIR_ESTIMATE {
        bigint estimate_id PK
        bigint repair_request_id FK
        string diagnosis_code
        int estimated_amount
        string approval_status
        datetime approved_at
    }
```

### 7.1 保証契約は注文明細に紐付く

BR-04により、保証は購入と同一注文でのみ加入できる。したがって `WARRANTY_CONTRACT` は `ORDER_ITEM` に対して0または1で紐付く。会員に直接紐付ける設計にすると、どの購入品に対する保証かが失われ、修理時の対象機器判定（BR-17）ができない。

### 7.2 年間利用回数の管理（BR-18）

`WARRANTY_USAGE.usage_year` に保証開始日を起点とした年度（1年目、2年目）を保持する。暦年ではなく契約年度で数えるため、判定時に日付計算をせずに済む。`WARRANTY_PLAN.annual_usage_limit` と突き合わせて可否を判定する。

---

## 8. SA-6 予約・管理・通知

```mermaid
erDiagram
    SHOWROOM ||--o{ SHOWROOM_SLOT : "枠を持つ"
    SHOWROOM_SLOT ||--o| RESERVATION : "予約される"
    MEMBER ||--o{ RESERVATION : "予約する"
    ADMIN_USER }o--|| ROLE : "所属する"
    ADMIN_USER ||--o{ AUDIT_LOG : "操作を記録"
    NOTIFICATION_TEMPLATE ||--o{ NOTIFICATION_LOG : "送信される"
    MEMBER ||--o{ NOTIFICATION_LOG : "受信する"
    ADMIN_USER {
        bigint admin_user_id PK
        string login_id UK
        string password_hash
        bigint role_id FK
        boolean mfa_enabled
        boolean is_active
    }
    ROLE {
        bigint role_id PK
        string role_name
        string permissions_json
    }
    AUDIT_LOG {
        bigint audit_log_id PK
        bigint admin_user_id FK
        string action_type
        string target_type
        string target_id
        string ip_address
        datetime occurred_at
    }
    NOTIFICATION_LOG {
        bigint notification_log_id PK
        bigint template_id FK
        bigint member_id FK
        string channel
        string status
        datetime sent_at
    }
```

### 8.1 監査ログ

NFR-S-14の対象（認証、権限変更、個人情報閲覧、受注データ変更）を `action_type` で区別する。保管先はTBD-06として基本設計内で決定する。

---

## 9. エンティティ一覧

| # | エンティティ | 区分 | 主な用途 |
|---|---|---|---|
| 1 | MEMBER | トランザクション | 会員 |
| 2 | MEMBER_ADDRESS | トランザクション | 配送先 |
| 3 | PLUS_SUBSCRIPTION | トランザクション | 有料会員契約 |
| 4 | PLUS_BILLING | 履歴 | 年会費課金 |
| 5 | CATEGORY | マスタ | 商品分類 |
| 6 | PRODUCT | マスタ | 製品 |
| 7 | SKU | マスタ | 販売単位 |
| 8 | PRODUCT_IMAGE | マスタ | 製品画像 |
| 9 | PRODUCT_SPEC | マスタ | スペック項目 |
| 10 | PRODUCT_COMPATIBILITY | マスタ | アクセサリ互換 |
| 11 | INVENTORY | トランザクション | 在庫集計 |
| 12 | INVENTORY_BUCKET | トランザクション | 分割在庫 |
| 13 | INVENTORY_TRANSACTION | 履歴 | 在庫増減 |
| 14 | RESTOCK_NOTIFICATION | トランザクション | 入荷通知登録 |
| 15 | TRADEIN_MODEL | マスタ | 下取り対象機種 |
| 16 | TRADEIN_PRICE_RULE | マスタ | 査定単価 |
| 17 | APPRAISAL | トランザクション | 査定 |
| 18 | APPRAISAL_CONDITION | トランザクション | 状態申告 |
| 19 | APPRAISAL_INSPECTION | トランザクション | 検品結果 |
| 20 | APPRAISAL_STATUS_HISTORY | 履歴 | 査定状態遷移 |
| 21 | CART | トランザクション | カート |
| 22 | CART_ITEM | トランザクション | カート明細 |
| 23 | ORDER | トランザクション | 注文 |
| 24 | ORDER_ITEM | トランザクション | 注文明細 |
| 25 | ORDER_STATUS_HISTORY | 履歴 | 注文状態遷移 |
| 26 | PAYMENT | トランザクション | 決済 |
| 27 | PAYMENT_TRANSACTION | 履歴 | 決済取引 |
| 28 | SHIPMENT | トランザクション | 出荷 |
| 29 | RETURN_REQUEST | トランザクション | 返品 |
| 30 | RETURN_ITEM | トランザクション | 返品明細 |
| 31 | WARRANTY_PLAN | マスタ | 保証プラン |
| 32 | WARRANTY_CONTRACT | トランザクション | 保証契約 |
| 33 | WARRANTY_USAGE | 履歴 | 保証利用 |
| 34 | REPAIR_REQUEST | トランザクション | 修理依頼 |
| 35 | REPAIR_ESTIMATE | トランザクション | 修理見積 |
| 36 | REPAIR_STATUS_HISTORY | 履歴 | 修理進捗 |
| 37 | SHOWROOM | マスタ | 店舗 |
| 38 | SHOWROOM_SLOT | マスタ | 予約枠 |
| 39 | RESERVATION | トランザクション | 予約 |
| 40 | ADMIN_USER | マスタ | 管理者 |
| 41 | ROLE | マスタ | ロール |
| 42 | AUDIT_LOG | 履歴 | 監査ログ |
| 43 | NOTIFICATION_TEMPLATE | マスタ | 通知テンプレート |
| 44 | NOTIFICATION_LOG | 履歴 | 通知送信 |
| 45 | BATCH_EXECUTION | 履歴 | バッチ実行管理（DOC-010 9.1で追加） |

計45エンティティ（マスタ16、トランザクション19、履歴10）。

---

## 10. 要件との対応

要件のうち、データ構造として特に反映した箇所を示す。

| 要件 | データ構造上の実現 |
|---|---|
| FR-004（バリエーション選択） | PRODUCT / SKU の分離（4.1） |
| BR-01, NFR-P-09（引当と競合） | INVENTORY_BUCKET による分割（4.2） |
| BR-06（査定の有効期限） | APPRAISAL.quote_expires_at |
| BR-07（返送期限） | APPRAISAL.return_due_on |
| BR-08（差額精算） | provisional_amount と final_amount の併存（5.1） |
| BR-03（与信と売上確定の分離） | PAYMENT / PAYMENT_TRANSACTION の分離（6.2） |
| BR-04（Careは購入時のみ） | WARRANTY_CONTRACT が ORDER_ITEM に従属（7.1） |
| BR-14（返品と下取りの交差） | RETURN_REQUEST.tradein_settlement_amount（6.4） |
| BR-18（年1回まで） | WARRANTY_USAGE.usage_year（7.2） |
| NFR-S-08（個人情報の暗号化） | 氏名・住所・電話の暗号化カラム |
| NFR-S-15（データ消去記録） | APPRAISAL_INSPECTION.data_erased（5.3） |
| NFR-O-14（不整合の手動補正） | INVENTORY_TRANSACTION による追跡（4.3） |

---

## 11. 積み残し

| ID | 項目 | 対応工程 |
|---|---|---|
| TBD-05 | INVENTORY_BUCKET の分割数。SKU特性ごとに可変とするか固定とするか | 詳細設計 |
| TBD-06 | AUDIT_LOG の保管先。DB内かログ基盤か（NFR-O-06の1年保管との兼ね合い） | 基本設計 |
| TBD-07 | ORDER_ITEM のシリアル番号管理。保証契約に必要だが、出荷時点でしか確定しない | 基本設計 |
| TBD-08 | 暗号化カラムに対する検索（会員検索FR-097）の実現方式 | 詳細設計 |

---

## 改訂履歴

| 版数 | 日付 | 内容 |
|---|---|---|
| 1.0 | 2026-08-16 | 初版作成 |
| 1.1 | 2026-08-16 | batch_execution をエンティティ一覧へ追加（ISS-05） |
