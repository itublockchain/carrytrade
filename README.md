# Carrywall

Farklı para birimlerinin faiz tokenlarını tek bir Avalanche L1'inde toplayan ve aralarında carry trade yapılmasını sağlayan faiz farkı borsası. Kullanıcı bir faiz tokenını teminat gösterir, başka bir para birimini borçlanır ve pozisyonunu tek işlemle kurar.

Bu repo zincir tarafını, backend'i ve ikisinin ortak kitaplıklarını içerir. Arayüz `web/` altında ayrı geliştiriliyor.

## Repo düzeni

| Klasör | İçinde ne var |
| --- | --- |
| `contracts/` | Sözleşmeler, testler, dağıtım betikleri (Foundry) |
| `packages/math/` | Sözleşmedeki hesapların TypeScript karşılığı ve senaryo tablosu |
| `packages/abi/` | Foundry çıktısından üretilen ABI'ler ve zincir başına adresler |
| `server/` | Fiyat bekçisi, likidatör, indexer ve API (Express, viem, SQLite) |
| `chain/` | L1 kurulum adımları |
| `web/` | Arayüz (bu repoda henüz yok) |

## Durum

| Parça | Durum |
| --- | --- |
| MarketEngine, RateModel, PriceModule, Registry, SwapPool, CarryRouter | Yazıldı, 221 test geçiyor |
| packages/math | Yazıldı, senaryo tablosu Solidity ile aynı dosyadan sınanıyor |
| packages/abi | Yazıldı, yerel zincir adresleri dahil |
| Sunucu | Yazıldı, demo senaryosu yerel zincirde uçtan uca geçiyor |
| Fuji'de L1, USDC gas tokenı, ICTT, aktarıcı | Yapılmadı, adımlar `chain/README.md` içinde |
| Gateway, GuaranteeVault, IndexVault | Sonraki sürüm, yazılmadı |
| Canlı fiyat sağlayıcı | Bağlı değil, sunucuda yalnızca aktarım yolu var |

## Kurulum

Gerekenler: Node 24 ya da üstü, pnpm, Foundry.

```sh
git clone --recurse-submodules https://github.com/itublockchain/carrywall.git
cd carrywall
pnpm install
```

Repo alt modülsüz klonlandıysa `git submodule update --init --recursive`.

TypeScript paketleri derlenmeden çalışır. Node kaynak dosyalarını doğrudan yürütür, bu yüzden paketlerde `enum` gibi derleme gerektiren sözdizimi kullanılmaz ve içe aktarmalar `.ts` uzantısıyla yazılır.

## Testler

```sh
pnpm test              # hepsi
pnpm contracts:test    # yalnız sözleşmeler
pnpm --filter @carrywall/math test
pnpm --filter @carrywall/server test
```

| Katman | Yer | Ne sınanır |
| --- | --- | --- |
| Senaryo | `contracts/test/scenario` | Dokümanlardaki sayılı örnekler. Beklenen değerler `packages/math/scenarios.json` dosyasından okunur |
| Birim | `contracts/test/unit` | Her fonksiyonun başarılı yolu ve her hatası |
| Fuzz | `contracts/test/fuzz` | Rastgele miktarlarla yuvarlama, LTV sınırı, likidasyon, router |
| Değişmez | `contracts/test/invariant` | Mimari dokümandaki sekiz kural, rastgele işlem dizilerinden sonra |
| Matematik | `packages/math/test` | Aynı senaryo tablosu, TypeScript tarafında |
| Uçtan uca | `server/test/e2e.test.ts` | Yerel zincirde dağıtım, pozisyon açma, kur oynatma, likidasyon, yen fonlama, kapama |

Uçtan uca test `anvil` ve `forge` bulamazsa atlanır.

Kapsam raporu: `cd contracts && forge coverage --no-match-coverage "(test|script|mocks)"`. Kaynak sözleşmelerde satır kapsamı %100.

## Yerelde çalıştırma

Üç terminal.

```sh
# 1. Yerel zincir
anvil --balance 1000000
```

```sh
# 2. Dağıtım ve tohumlama. Anahtarlar anvil'in herkesçe bilinen geliştirme anahtarlarıdır.
cd contracts
export DEPLOYER_KEY=0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80
PRICE_SIGNER=0x70997970C51812dc3A010C7d01b50e0d17dc79C8 \
  forge script script/Deploy.s.sol --rpc-url http://127.0.0.1:8545 --broadcast --private-key $DEPLOYER_KEY
SEED_LIQUIDATOR=0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC \
  forge script script/Seed.s.sol --rpc-url http://127.0.0.1:8545 --broadcast --private-key $DEPLOYER_KEY
```

```sh
# 3. Sunucu
cd server
cp .env.example .env
# .env içine:
#   PRICE_SIGNER_KEY=0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d
#   LIQUIDATOR_KEY=0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a
#   ADMIN_TOKEN=dev
pnpm start
```

```sh
curl http://127.0.0.1:8787/health
curl http://127.0.0.1:8787/markets
# Dolar 48 liradan 60 liraya
curl -X POST http://127.0.0.1:8787/admin/fx -H "x-admin-token: dev" \
  -H "content-type: application/json" -d '{"currency":"TRY","unitsPerUsd":"60"}'
```

Yerel zincirde adresler her dağıtımda aynıdır ve `packages/abi/addresses/31337.json` içinde durur. Dağıtım betiği değişirse `pnpm abi` ile ABI'ler ve adresler yeniden üretilir.

## Sözleşmeler

| Sözleşme | Görevi |
| --- | --- |
| `CarryRouter` | Kullanıcının konuştuğu tek sözleşme. Yerel USDC'yi sarar, fiyatı tazeler, pozisyonu tek işlemde kurar ve kapatır. Durum tutmaz |
| `MarketEngine` | Bütün piyasaların teminatı, borcu, faizi ve likidasyonu. Para yalnızca burada durur |
| `SwapPool` | Faiz tokenı ile WUSDC, fonlama birimi ile WUSDC arasında oracle fiyatından takas |
| `PriceModule` | İmzalı fiyat verisini doğrular, fon değeri ile kuru çarpar, bayatlığı denetler |
| `RateModel` | Kullanım oranından borç faizi |
| `Registry` | Token kartları, basım limitleri, günlük giriş hızı ve roller |

Roller: `OWNER` (rol atar, duraklatmayı kaldırır), `CURATOR` (piyasa, havuz, parametre), `GUARDIAN` (yalnızca duraklatır), `MINTER` (`Registry.consume` ve `release`). Duraklatma yalnızca yeni borcu kapatır. `repay`, `supplyCollateral`, `withdraw` ve `liquidate` hiçbir rol tarafından kapatılamaz.

Fuji dağıtımı için `chain/README.md`.

## Arayüz için notlar

**Paketler.** `@carrywall/abi` ABI'leri, adresleri ve viem zincir tanımını verir. `@carrywall/math` ekrandaki bütün sayıları sözleşmeyle aynı formülle hesaplar.

```ts
import { carryRouterAbi, errorsAbi, getDeployment, carrywallChain } from "@carrywall/abi";
import { netCarry, breakEven, liqDistance, borrowAmountForLeverage, previewOpen } from "@carrywall/math";
```

**Ondalık.** Zincirdeki her token ve yerel USDC 18 ondalıklıdır. Arayüz hiçbir yerde 6 ondalıkla uğraşmaz. Bütün miktarlar, oranlar ve fiyatlar 1e18 ölçekli `bigint` olarak taşınır, ondalığa yalnızca ekrana yazarken çevrilir (`formatWad`, `formatPercent`).

**Pozisyon açma.**

1. `GET /price?tokens=<teminat>,<borç>` ile taze `payload` alınır.
2. Kaldıraçtan `borrowAmountForLeverage`, önizlemeden `minCollateralOut` hesaplanır. Kayma payı %0,5.
3. `MarketEngine.isOperator(kullanıcı, router)` yanlışsa önce `setOperator(router, true)` imzalatılır. Bir kez yapılır.
4. `CarryRouter.open` önce deneme olarak çalıştırılır, sonra gönderilir. Özsermaye işlemin değeridir (`value`).

Kapatmada `repayShares` ve `collateralIn` için `type(uint256).max` tamamı anlamına gelir.

**Hatalar.** `MarketEngine` içinde başlayan bir hata `CarryRouter` üzerinden döner ve router'ın kendi ABI'sinde yoktur. Çözümlemek için `errorsAbi` kullanılır.

**Taze okuma.** `healthFactor` ve `previewOpen` zincirde kayıtlı fiyattan cevap verir, kur gözlemi piyasa saatlerinde 10 dakika geçerlidir. Sunucu demo modunda fiyatı dakikada bir zincire de yazar ve demo panelindeki her değişiklikten hemen sonra yazar. Kaydırıcı oynarken sayılar `@carrywall/math` ile, kaydırıcı durunca zincirden okunur.

**API.** Bütün miktarlar ondalık metin olarak döner.

| Yöntem ve yol | Ne döner |
| --- | --- |
| `GET /health` | Son işlenen blok, zincir başı, son fiyat zamanı |
| `GET /price?tokens=a,b` | İmzalı güncelleme paketi (`payload`) ve tokenların güncel fiyatı |
| `GET /tokens` | Token kartları, fiyat, yıllık getiri, basım limiti ve basılan miktar |
| `GET /markets` | Piyasalar, kullanım oranı, borç ve borç veren faizi, teminat tokenının getirisi |
| `GET /markets/{id}/rates` | Piyasanın faiz geçmişi |
| `GET /prices/history?feed=<id>` | Bir beslemenin zincire yazılmış gözlemleri |
| `GET /positions/{adres}` | Açık pozisyonlar, borç, sağlık oranı, likidasyon fiyatı |
| `GET /history/{adres}` | Adresin işlem ve likidasyon geçmişi |
| `GET /leaderboard?since=<unix>` | Carry ligi sıralaması |
| `POST /admin/fx` | Kur ya da kaynak (piyasa, mesai dışı) ayarı. Gövde `{currency, unitsPerUsd}` ya da `{currency, usdPerUnit}`, isteğe bağlı `source` |
| `POST /admin/nav` | Fon değeri ya da yıllık getiri. Gövde `{token, value, annualYield}` |
| `POST /admin/liquidate` | Likidatörü beklemeden çalıştırır |
| `POST /admin/push` | Güncel fiyatı zincire yazar |

Yönetici uç noktaları `x-admin-token` başlığı ister ve yalnızca demo modunda açıktır. Kur tek adımda en fazla %45 oynatılabilir, daha büyük hareket adım adım yapılır.

## Dokümanlardan ayrılan yerler

Kod üç dokümanı (ürün AR-GE planı, teknik tasarım, kod mimarisi) izler. Ayrıldığı yerler ve nedenleri:

1. **Eski fiyat güncellemesi reddedilmez, atlanır.** Mimari dokümanda zaman damgası kayıtlı gözlemden yeni olmayan güncelleme `OldUpdate` ile geri döner. Çekme modelinde her kullanıcı kendi paketini getirir ve işlemlerin sırası belli değildir. Bu kuralla, daha taze fiyat taşıyan bir işlem önce girince diğer kullanıcının işlemi geri dönerdi. Eski gözlem yok sayılır, yenisi yerinde kalır. Gelecek tarihli güncelleme `FutureUpdate` ile reddedilir.
2. **Sıçrama sınırı reddeder, teyit beklemez.** Teknik tasarımdaki "bir sonraki güncellemeyle teyit" adımı yok. `maxJump` aşılırsa paket `JumpTooLarge` ile geri döner. Gerçek bir sıçramada küratör sınırı genişletir. Sınır besleme başına tutulur (`maxJumpOf`).
3. **`withdraw` ve `repay` pay alır.** Arayüz tanımı böyle, yuvarlama tablosu ise miktar alıyormuş gibi yazılmış. Türetilen değer her durumda protokol lehine yuvarlanır. `repay` pozisyondaki payla sınırlanır, `type(uint256).max` borcun tamamını öder.
4. **Roller Registry'de durur.** MarketEngine ve SwapPool rolleri Registry'den okur, yetki devri tek yerde yapılır. PriceModule kimseyi çağırmadığı için kendi rollerini tutar.
5. **Router artan bakiyeyi kullanıcıya gönderir.** Dokümandaki son kontrol router'da bakiye kalmışsa geri döner. Bu kuralla router'a bir wei gönderen herkes bütün kullanıcıları kilitleyebilirdi.
6. **`config`, `state`, `position`, `assets`, `feeds`, `pools` struct döndürür.** Çağrı imzası aynı, dönüş tek bir yapı.
7. **Risk parametrelerinde ek koşul.** `lltv × (1 + liqBonus) ≤ 1`. Bu sağlanmazsa yeni sağlıksız olmuş bir pozisyonun likidasyonu sağlık oranını düşürür.
8. **Eklenen fonksiyonlar.** `SwapPool.quoteExactOut`, `SwapPool.setPaused`, `MarketEngine.setFeeRecipient`, `MarketEngine.allMarkets`, `PriceModule.digest`. Var olan arayüzler değişmedi.
9. **Eklenen hatalar.** `ZeroAddress`, `InvalidParams`, `InvalidPayload`, `FutureUpdate`, `AssetExists`, `InvalidDecimals`, `PoolNotFound`, `PoolExists`, `PoolPaused`, `Reentrancy`, `NativeTransferFailed`.
10. **`liquidate` boş fiyat paketi kabul eder.** Kayıtlı fiyat bayat değilse likidatör paket getirmek zorunda değildir. Bayatsa işlem geri döner.
11. **WUSDC bu repoda yazıldı.** ICTT reposundaki sarılmış yerel token ile aynı arayüze sahip. Dağıtımda `WUSDC` değişkeniyle onun adresi verilebilir.
12. **AccessList yazıldı.** Demoda dağıtılmaz, izinli piyasa ve havuz yolları onunla sınanır.
13. **Sunucu fiyatı zincire de yazar.** Protokol buna ihtiyaç duymaz, okuma fonksiyonlarının taze kalması için yapılır.
14. **Örnek tokenlar** `mTRY` ve `mJPY` adını taşır.

Varsayım olan sayılar: yen faiz eğrisi (taban %0,5, hedefte %4,5), yen piyasasının borç limiti (80 milyon yen), yen tokenının basım limiti. Dokümanlarda yoklar.

## Bilinen sınırlar

- **Gecikme arbitrajı.** SwapPool fiyatı oracle'dan alır ve fiyat çekme modeliyle gelir. İki imzalı fiyat arasındaki fark takas ücretinden büyükse, eski fiyatla alıp yeni fiyatla satan kazanır ve bedelini havuza likidite koyan öder. Demoda likidite ekibindir ve para oyun parasıdır. Gerçek sürümden önce ele alınması gerekir.
- **Likidasyon primi.** Tamamı likidatöre gider. Beşte birinin sigorta fonuna ayrılması GuaranteeVault ile gelir.
- **Kötü borç.** Yalnızca o piyasanın borç verenlerine yansır. Bir piyasanın arzının tamamına yakını silinirse pay oranı bozulur ve piyasa yeni arza kapanabilir.
- **Toz pozisyon.** Tek likidasyonda borcun en fazla yarısı kapanır, çok küçük bir borcun yarısı sıfıra yuvarlanır.
- **Canlı mod.** Fiyat sağlayıcı bağlı değil. `MODE=live` yolu yalnızca biçim olarak hazır.
- **Statik analiz.** `forge lint` çalıştırıldı. Slither çalıştırılmadı, denetim yapılmadı.
- **Lisans.** Seçilmedi. Kaynak dosyalarda `UNLICENSED` yazıyor.
