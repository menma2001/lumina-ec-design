# API仕様書

**文書ID**: DOC-009
**版数**: 1.0（ドラフト）
**工程**: 詳細設計
**前提文書**: DOC-007 機能設計書 / DOC-008 テーブル定義書
**位置づけ**: 画面とサーバ間、および外部システムとのインターフェースを定義する。

---

## 1. 設計方針

| ID | 方針 | 理由 |
|---|---|---|
| AP-01 | REST形式、JSON（`application/json; charset=utf-8`）とする | — |
| AP-02 | URLにバージョンを含める（`/api/v1/...`） | 破壊的変更時に併存させるため |
| AP-03 | エラー応答はRFC 9457（Problem Details）に準拠する | 形式を統一し、クライアント実装を単純化する |
| AP-04 | 個人情報をURLパスやクエリに含めない | アクセスログへの残留を防ぐ（NFR-O-05） |
| AP-05 | 一覧取得はカーソル方式のページネーションとする | 受注10万件（NFR-P-06）でOFFSETが劣化するため |
| AP-06 | 更新系APIは冪等キーを受け付ける | 二重送信・リトライ対策（DOC-007 2.6） |
| AP-07 | 在庫の正確な数値は返さない | 3.4参照 |

---

## 2. 共通仕様

### 2.1 認証・認可

| 区分 | 方式 |
|---|---|
| 会員向け | セッションID を HttpOnly / Secure / SameSite=Lax の Cookie で保持。更新系は CSRF トークンを併用 |
| 管理機能 | 同上に加え、ログイン時に二要素認証（NFR-S-05）。社内ネットワークからのみ許可（NFR-S-16） |
| セッション有効期間 | 会員30日（再認証なしの継続）、管理者8時間 |
| 重要操作 | 決済方法変更・退会は直近15分以内の再認証を要求する |

**トークンをlocalStorageに保持する方式を採らない理由**：XSSが発生した際にトークンを窃取されるため。HttpOnly Cookieであればスクリプトから読み出せない。CSRFはトークン併用で対処する。

### 2.2 共通リクエストヘッダ

| ヘッダ | 必須 | 説明 |
|---|---|---|
| Content-Type | 更新系で必須 | `application/json` |
| X-CSRF-Token | 更新系で必須 | セッションに紐づくトークン |
| Idempotency-Key | 一部で必須 | 注文確定等（AP-06） |
| X-Request-Id | 任意 | クライアント発行の追跡ID。ログに記録する |

### 2.3 共通レスポンスヘッダ

| ヘッダ | 説明 |
|---|---|
| X-Request-Id | サーバ側で発行または引き継ぎ。障害調査の起点となる |
| Cache-Control | 参照系の一部で `public, max-age=300`。認証必須APIは `no-store` |

### 2.4 HTTPステータスの使い分け

| コード | 用途 |
|---|---|
| 200 | 正常（取得・更新） |
| 201 | 作成成功 |
| 202 | 受理したが処理未完了（決済が不確定な注文確定：4.1） |
| 400 | 入力値の形式誤り |
| 401 | 未認証 |
| 403 | 権限不足 |
| 404 | 対象が存在しない、または参照権限がない |
| 409 | 業務上の競合（在庫不足、査定期限切れ、楽観ロック競合） |
| 422 | 形式は正しいが業務ルールに反する |
| 429 | レート制限超過 |
| 500 | サーバ内部エラー |
| 503 | 縮退運転中（NFR-A-07） |

**404と403の使い分け**：他会員のリソースを指定された場合、403ではなく404を返す。403だと「そのIDのリソースは存在する」ことが判明し、ID列挙による情報漏洩につながる。

### 2.5 エラーレスポンス形式

```json
{
  "type": "https://api.lumina.example/errors/stock-shortage",
  "title": "在庫が不足しています",
  "status": 409,
  "code": "ORD-001",
  "detail": "選択された商品の在庫が不足しています。数量を変更してください。",
  "instance": "/api/v1/orders",
  "errors": [
    {
      "field": "items[0].quantity",
      "code": "ORD-001-1",
      "message": "在庫数を超えています"
    }
  ],
  "requestId": "req-01J8XKQ2M3"
}
```

`detail` は会員へそのまま表示できる日本語とする。内部的な例外メッセージやスタックトレースは返さない（情報漏洩の防止）。

### 2.6 ページネーション

```
GET /api/v1/admin/orders?limit=50&cursor=eyJvcmRlcl9pZCI6MTIzNH0
```

```json
{
  "items": [ ... ],
  "nextCursor": "eyJvcmRlcl9pZCI6MTI4NH0",
  "hasNext": true
}
```

総件数は既定で返さない。10万件規模でのCOUNTが重いためである。総件数が必要な画面では `includeTotal=true` を指定し、概算値を返す。

### 2.7 レート制限

| 対象 | 制限 |
|---|---|
| ログイン | 同一IPから10回/分 |
| 会員登録 | 同一IPから5回/時 |
| 下取り査定 | 会員あたり30回/時 |
| 参照系全般 | 会員あたり300回/分 |

超過時は429と `Retry-After` ヘッダを返す。

---

## 3. エンドポイント一覧（会員向け）

### 3.1 商品・在庫

| メソッド | パス | 概要 | 認証 | 対応FR |
|---|---|---|---|---|
| GET | /api/v1/products | 製品一覧 | 不要 | FR-001, FR-002 |
| GET | /api/v1/products/{productId} | 製品詳細（SKU一覧を含む） | 不要 | FR-003, FR-004 |
| GET | /api/v1/products/compare | スペック比較 | 不要 | FR-006 |
| GET | /api/v1/skus/{skuId}/availability | 在庫状況 | 不要 | FR-005 |
| POST | /api/v1/skus/{skuId}/restock-notifications | 入荷通知登録 | 要 | FR-061 |

### 3.2 会員

| メソッド | パス | 概要 | 認証 | 対応FR |
|---|---|---|---|---|
| POST | /api/v1/members | 会員登録 | 不要 | FR-009 |
| POST | /api/v1/members/verify-email | メール確認 | 不要 | FR-010 |
| POST | /api/v1/auth/login | ログイン | 不要 | FR-011 |
| POST | /api/v1/auth/logout | ログアウト | 要 | FR-011 |
| POST | /api/v1/auth/password-reset-requests | 再設定申請 | 不要 | FR-012 |
| PUT | /api/v1/auth/password | 再設定実行 | 不要（トークン） | FR-012 |
| GET/PUT | /api/v1/me | プロフィール参照・更新 | 要 | FR-013 |
| GET/POST | /api/v1/me/addresses | 配送先一覧・追加 | 要 | FR-014 |
| PUT/DELETE | /api/v1/me/addresses/{addressId} | 配送先更新・削除 | 要 | FR-014 |
| POST | /api/v1/me/withdrawal | 退会 | 要（再認証） | FR-016 |

### 3.3 カート・注文・決済

| メソッド | パス | 概要 | 認証 | 対応FR |
|---|---|---|---|---|
| GET | /api/v1/cart | カート取得 | 要 | FR-022 |
| POST | /api/v1/cart/items | カート投入 | 要 | FR-022 |
| PUT/DELETE | /api/v1/cart/items/{itemId} | 数量変更・削除 | 要 | FR-023 |
| POST | /api/v1/orders/preview | 注文内容の試算 | 要 | FR-025, FR-042 |
| POST | /api/v1/orders | 注文確定 | 要 | FR-043 |
| GET | /api/v1/orders/{orderNo} | 注文詳細 | 要 | FR-045 |
| GET | /api/v1/orders/{orderNo}/status | 注文処理状況 | 要 | 4.1 |
| POST | /api/v1/orders/{orderNo}/cancel | キャンセル | 要 | FR-046 |
| POST | /api/v1/payments/tokens | カードトークン化 | 要 | FR-048 |

### 3.4 下取り

| メソッド | パス | 概要 | 認証 | 対応FR |
|---|---|---|---|---|
| GET | /api/v1/tradein/models | 対象機種検索 | 不要 | FR-027 |
| POST | /api/v1/tradein/simulations | 試算（保存しない） | 不要 | FR-008 |
| POST | /api/v1/tradein/appraisals | 仮査定の実行・保存 | 要 | FR-029, FR-030 |
| GET | /api/v1/tradein/appraisals | 査定一覧 | 要 | FR-031 |
| GET | /api/v1/tradein/appraisals/{appraisalId} | 査定詳細 | 要 | FR-031 |
| POST | /api/v1/tradein/appraisals/{appraisalId}/re-quote | 再査定 | 要 | FR-032 |
| POST | /api/v1/tradein/appraisals/{appraisalId}/difference-response | 差額の承諾・非承諾 | 要 | FR-037 |

### 3.5 返品・修理・保証・予約

| メソッド | パス | 概要 | 認証 | 対応FR |
|---|---|---|---|---|
| POST | /api/v1/returns | 返品申請 | 要 | FR-068 |
| GET | /api/v1/returns/{returnId} | 返品状況 | 要 | FR-070 |
| GET | /api/v1/repairs/eligible-items | 修理可能な機器一覧 | 要 | FR-076 |
| POST | /api/v1/repairs/judgements | 保証区分の事前判定 | 要 | FR-078 |
| POST | /api/v1/repairs | 修理申込 | 要 | FR-079 |
| GET | /api/v1/repairs/{repairId} | 進捗照会 | 要 | FR-084 |
| POST | /api/v1/repairs/{repairId}/estimate-response | 見積の承認・非承認 | 要 | FR-082 |
| GET | /api/v1/warranties | 保証契約一覧 | 要 | FR-089 |
| GET | /api/v1/showrooms/{showroomId}/slots | 空き枠照会 | 要 | FR-090 |
| POST | /api/v1/reservations | 予約登録 | 要 | FR-091 |

---

## 4. 主要API詳細

### 4.1 POST /api/v1/orders（注文確定）

本システムで最も複雑なAPI。DOC-007 PR-01に対応する。

**リクエスト**

```
POST /api/v1/orders
Idempotency-Key: idem-01J8XKQ2M3F7
X-CSRF-Token: ...
```

```json
{
  "cartId": 8823,
  "shippingAddressId": 412,
  "desiredDeliveryOn": "2026-08-22",
  "warranty": {
    "skuId": 1041,
    "planId": 2
  },
  "appraisalId": 7731,
  "payment": {
    "method": "CREDIT",
    "installmentCount": 24,
    "token": "tok_9f3a..."
  },
  "agreements": {
    "terms": true,
    "tradeinReturnDeadline": true
  }
}
```

`agreements.tradeinReturnDeadline` は、返送期限と超過時の請求（BR-07）への同意である。DOC-006 4.2で注文確認画面に明示することとした事項を、APIレベルでも必須とする。同意なしの注文を受け付けない。

**正常応答（200）**

```json
{
  "orderNo": "LM2026081600001234",
  "status": "CONFIRMED",
  "totalAmount": 98600,
  "breakdown": {
    "subtotal": 124800,
    "shippingFee": 0,
    "warrantyAmount": 14800,
    "tradeinApplied": -41000
  },
  "tradein": {
    "appraisalId": 7731,
    "returnDueOn": "2026-09-05"
  },
  "estimatedDeliveryOn": "2026-08-22"
}
```

**決済が不確定な場合（202）**

DOC-007 2.5に対応する。与信がタイムアウトした場合、確定でも失敗でもない状態を返す。

```json
{
  "orderNo": "LM2026081600001234",
  "status": "PROCESSING",
  "pollingUrl": "/api/v1/orders/LM2026081600001234/status",
  "retryAfterSeconds": 10
}
```

クライアントは `pollingUrl` を最大3回、10秒間隔で照会する。この間、画面は「処理中」を表示する。

**エラー応答**

| 状況 | コード | HTTP | 挙動 |
|---|---|---|---|
| 在庫不足 | ORD-001 | 409 | どのSKUが不足かを `errors` で返す |
| 査定の有効期限切れ | ORD-002 | 409 | 再査定への導線を提示 |
| 査定が他注文に充当済 | ORD-003 | 409 | — |
| Care対象外SKU | ORD-004 | 422 | — |
| 同意未取得 | ORD-005 | 422 | — |
| 与信失敗 | PAY-001 | 409 | 補償処理実行済。別の決済手段を促す |
| 冪等キーの重複（処理中） | ORD-006 | 409 | 二重送信。既存処理の完了を待つよう案内 |

**冪等キーが既に処理済みの場合**：エラーではなく、200で元の処理結果を返す。ネットワーク断による再送を正常に扱うためである。

### 4.2 POST /api/v1/orders/preview（試算）

注文確定前に、金額・送料・充当額を算出する。**在庫の引当は行わない。**

```json
{
  "cartId": 8823,
  "shippingAddressId": 412,
  "appraisalId": 7731,
  "warranty": { "skuId": 1041, "planId": 2 }
}
```

応答は4.1の `breakdown` と同形式に加え、注意事項を返す。

```json
{
  "breakdown": { ... },
  "warnings": [
    {
      "code": "WRN-001",
      "message": "下取り査定の有効期限は2026-08-24です"
    },
    {
      "code": "WRN-002",
      "message": "選択中の商品はコンビニ決済をご利用いただけません"
    }
  ]
}
```

`WRN-002` はDOC-008 3.6の `allow_convenience_payment` に対応する。決済方法を選ぶ前に警告を返すことで、選択後の差し戻しを防ぐ。

### 4.3 GET /api/v1/skus/{skuId}/availability（在庫状況）

```json
{
  "skuId": 1041,
  "availability": "LOW_STOCK",
  "allowConveniencePayment": false,
  "estimatedShipDays": 2
}
```

| 値 | 意味 |
|---|---|
| IN_STOCK | 在庫あり |
| LOW_STOCK | 残りわずか（閾値未満） |
| OUT_OF_STOCK | 在庫なし |

**正確な在庫数を返さない理由（AP-07）**：競合他社に販売状況を把握される、転売目的の在庫監視に利用される、といった懸念がある。会員が購入判断に必要な情報は「買えるかどうか」であり、数値そのものではない。

### 4.4 POST /api/v1/tradein/appraisals（仮査定）

```json
{
  "modelId": 3312,
  "conditions": [
    { "itemCode": "EXTERIOR", "grade": "B" },
    { "itemCode": "SCREEN", "grade": "A" },
    { "itemCode": "BATTERY", "grade": "B" },
    { "itemCode": "ACCESSORIES", "grade": "C" }
  ]
}
```

```json
{
  "appraisalId": 7731,
  "provisionalAmount": 38000,
  "bonusAmount": 3800,
  "totalAmount": 41800,
  "quoteExpiresAt": "2026-08-24T14:32:00+09:00",
  "notice": "お届け後14日以内に旧端末をご返送ください。期限を過ぎた場合、充当額を全額ご請求します。"
}
```

`bonusAmount` はPlus会員の上乗せ（BR-09）。会員ランクが後に変わっても、この査定には影響しない（査定時点のスナップショット）。

### 4.5 POST /api/v1/tradein/appraisals/{appraisalId}/difference-response（差額承諾）

```json
{
  "response": "ACCEPT"
}
```

| 値 | 挙動 |
|---|---|
| ACCEPT | 差額を追加請求または返金（DOC-007 4.2） |
| REJECT | 機種を返送し、充当額を全額請求 |

**エラー**

| 状況 | コード | HTTP |
|---|---|---|
| 承諾期限を超過 | TRD-001 | 409 |
| 既に応答済み | TRD-002 | 409 |
| 差額通知が未送信 | TRD-003 | 422 |

### 4.6 POST /api/v1/repairs/judgements（保証区分の事前判定）

修理申込の前段で、保証区分を判定して提示する（DOC-007 6.1）。

```json
{
  "orderItemId": 55210,
  "symptomCode": "SCREEN_CRACK"
}
```

```json
{
  "judgement": "COPAYMENT",
  "reason": "Lumina Care（3年プラン）が適用されます。今年度の残り利用回数は1回です。",
  "copaymentAmount": 5500,
  "remainingUsage": 1,
  "caution": "お預かり後の診断結果により、区分が変わる場合があります。"
}
```

`caution` は必ず返す。BR-19により診断で覆りうるため、事前判定を確定と受け取られないようにする。

---

## 5. エンドポイント一覧（管理機能）

| メソッド | パス | 概要 | 対応FR | ロール |
|---|---|---|---|---|
| GET | /api/v1/admin/orders | 受注検索 | FR-095 | CS |
| GET | /api/v1/admin/orders/{orderNo} | 受注詳細 | FR-095 | CS |
| PUT | /api/v1/admin/orders/{orderNo}/status | 状態変更 | FR-096 | CS |
| GET | /api/v1/admin/returns | 返品一覧 | FR-070 | CS |
| PUT | /api/v1/admin/returns/{returnId}/approval | 承認・否認 | FR-070 | CS |
| POST | /api/v1/admin/returns/{returnId}/inspection | 検品結果登録 | FR-072 | CS |
| GET | /api/v1/admin/appraisals | 査定一覧 | FR-035 | CS |
| POST | /api/v1/admin/appraisals/{id}/inspection | 本査定登録 | FR-035 | CS |
| GET | /api/v1/admin/repairs | 修理一覧 | FR-080 | CS |
| POST | /api/v1/admin/repairs/{id}/diagnosis | 診断登録 | FR-080 | CS |
| GET/POST/PUT | /api/v1/admin/products | 商品マスタ | FR-094 | 商品 |
| GET/PUT | /api/v1/admin/skus/{skuId} | SKU管理 | FR-094 | 商品 |
| GET | /api/v1/admin/inventories | 在庫一覧 | FR-055 | 商品 |
| POST | /api/v1/admin/inventories/{skuId}/adjustments | 在庫調整 | FR-059 | 商品 |
| GET/POST | /api/v1/admin/tradein-price-rules | 査定基準 | FR-098 | 商品 |
| GET | /api/v1/admin/members | 会員検索 | FR-097 | CS |
| GET | /api/v1/admin/members/{memberId} | 会員詳細（マスク） | FR-097 | CS |
| POST | /api/v1/admin/members/{memberId}/reveal | 個人情報の表示 | NFR-S-09 | CS |
| GET | /api/v1/admin/audit-logs | 監査ログ照会 | FR-100 | 管理者 |

### 5.1 個人情報の表示API

`POST /api/v1/admin/members/{memberId}/reveal` は、マスクされた氏名・住所・電話を復号して返す。

```json
{
  "reason": "REPAIR_INQUIRY",
  "note": "修理依頼#8821に関する電話問い合わせ対応"
}
```

理由の入力を必須とし、監査ログに記録する（NFR-S-14）。GETではなくPOSTとしているのは、副作用（監査ログ記録）を伴うためである。

---

## 6. 外部システム連携

自社から呼び出す外部APIの仕様。詳細は各社の仕様書に従うが、本システム側の扱いを定義する。

### 6.1 決済代行

| 用途 | 呼出タイミング | 冪等性の担保 | リトライ |
|---|---|---|---|
| 与信 | 注文確定フェーズ2 | 注文の冪等キーを取引識別子として送出 | しない（不確定状態として扱う） |
| 売上確定 | 出荷完了時 | 与信取引IDを指定 | 2回 |
| 与信取消 | 出荷前キャンセル時 | 与信取引IDを指定 | 2回 |
| 返金 | 返品完了時 | 返品IDを識別子として送出 | 3回 |
| 取引照会 | 不確定解消バッチ | — | 3回 |

**与信をリトライしない理由**：二重与信のリスクがある。冪等キーを送出しているとはいえ、代行側の実装に依存するため、リトライせず照会で確認する方式を採る。

### 6.2 配送業者

| 用途 | 呼出タイミング | 失敗時 |
|---|---|---|
| 送り状発行 | 出荷指示時 | 2回リトライ後、出荷保留としてCS通知 |
| 集荷依頼 | 修理申込時 | 2回リトライ後、CS通知 |
| 配送状況照会 | 会員の照会時 | 画面上でエラー表示（業務は継続） |

### 6.3 メール配信

キュー経由の非同期送信（DOC-007 8.1）。APIからは即時応答を返し、送信結果は `notification_log` に記録する。

---

## 7. エラーコード体系

| 接頭辞 | 領域 | 例 |
|---|---|---|
| AUTH | 認証・認可 | AUTH-001 認証失敗、AUTH-002 アカウントロック |
| MEM | 会員 | MEM-001 メールアドレス重複 |
| ORD | 注文 | ORD-001 在庫不足、ORD-002 査定期限切れ |
| PAY | 決済 | PAY-001 与信失敗、PAY-002 決済手段が利用不可 |
| TRD | 下取り | TRD-001 承諾期限超過 |
| RTN | 返品 | RTN-001 返品可能期間外 |
| RPR | 修理 | RPR-001 対象機器が購入履歴にない |
| SYS | システム | SYS-001 内部エラー、SYS-002 縮退運転中 |

コード体系を領域別に分けることで、障害発生時にログの集計から問題箇所を特定しやすくする（NFR-O-07）。

---

## 8. 積み残し

| ID | 項目 | 状況 |
|---|---|---|
| TBD-02 | 分割払い契約中の返品時の精算 | 未解決（DOC-008より継続） |
| TBD-12 | 不確定決済の照会回数と間隔 | 本書で暫定値（3回・10秒）を設定。決済代行の仕様確認後に確定 |
| TBD-13 | 管理APIのレート制限。社内利用のため不要とするか、内部不正対策として設けるか | 未解決 |

---

## 改訂履歴

| 版数 | 日付 | 内容 |
|---|---|---|
| 1.0 | 2026-08-16 | 初版作成 |
