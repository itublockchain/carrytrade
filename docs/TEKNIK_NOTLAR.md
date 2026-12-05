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
| MarketEngine, RateModel, PriceModule, Registry, SwapPool, CarryRouter | Yazıldı, demo sürümü |
| GuaranteeVault, IndexVault, Gateway | Yazıldı, demoda dağıtılmıyor. Ayrıntı aşağıda |
| Sözleşme testleri | 303 test geçiyor, kaynak sözleşmelerde satır kapsamı %100 |
| packages/math | Yazıldı, senaryo tablosu Solidity ile aynı dosyadan sınanıyor |
| packages/abi | Yazıldı, yerel zincir adresleri dahil |
| Sunucu | Yazıldı, demo senaryosu yerel zincirde uçtan uca geçiyor |
| Fuji'de L1 | Kuruldu. Sözleşmeler dağıtıldı ve tohumlandı, demo senaryosu zincirde üst üste üç kez geçti. Ayrıntı aşağıda |
| C-Chain köprüsü (ICTT) ve aktarıcı | Yapılmadı, adımlar `chain/README.md` (depo kökünde) içinde |
| Canlı fiyat sağlayıcı | Bağlı değil, sunucuda yalnızca aktarım yolu var |

## Kurulum

Gerekenler: Node 24 ya da üstü, pnpm, Foundry.

```sh
git clone --recurse-submodules https://github.com/itublockchain/carrytrade.git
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

Kapsam raporu: `cd contracts && forge coverage --no-match-coverage "(test|script|mocks|vendor)"`. Kaynak sözleşmelerde satır kapsamı %100.

Statik analiz: `cd contracts && slither .` (ayarlar `slither.config.json` içinde). Sonuçların değerlendirmesi "Bilinen sınırlar" başlığında.

## Yerelde çalıştırma

Üç terminal.

```sh
# 1. Yerel zincir
anvil --balance 1000000
```

```sh
# 2. Dağıtım ve tohumlama. Anahtar, anvil açılırken yazdırdığı ilk hesabın özel anahtarıdır.
cd contracts
export DEPLOYER_KEY=<anvil'in ilk hesabının anahtarı>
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

## Canlı zincir

| | |
| --- | --- |
| Ad | Carrywall (Fuji test ağında Avalanche L1) |
| Zincir kimliği | 818718 |
| RPC | `https://managed-nodes.avax.network/ext/bc/28PcrBUQ38uwtavwUsreMP6B1SHeJ3uUZZG3sULFA9xju8Kp5w/rpc` |
| Yerel para | USDC, 18 ondalık |
| Adresler | `packages/abi/addresses/818718.json`, kodda `getDeployment(818718)` |
| Düğüm | Builder Console'un barındırdığı test düğümü, 12 Aralık 2026'da kapanır |

Sunucuyu bu zincire bağlamak için `server/.env` içinde `RPC_URL` ve `CHAIN_ID=818718`. Demo senaryosunu zincirde baştan sona denemek için sunucu çalışırken:

```sh
pnpm --filter @carrywall/server smoke
```

Bu zincirin iki özelliği hem sunucuyu hem arayüzü etkiler.

**Bloklar yalnızca işlem geldikçe üretilir.** Cüzdanın işlemi göndermeden önce yaptığı deneme (`eth_call`, `eth_estimateGas`) son bloğun zamanında çalışır ve o zaman gerçek saatin gerisinde olabilir. Bunun üç sonucu var:

- Fiyat paketinin zaman damgası son bloğun ilerisinde olursa deneme `FutureUpdate` ile geri döner. Sunucu `GET /price` paketlerini bu yüzden son bloğun zamanını geçmeyecek şekilde damgalar.
- Gas tahmini eksik çıkabilir. Son blok aynı piyasaya dokunduysa denemede hiç zaman geçmemiş olur ve faiz birikimi çalışmaz, gerçek işlemde çalışır. Arayüz tahmine pay eklemeli. Sunucu ve deneme betiği tahminin 1,5 katına 100 bin gas ekliyor.
- Sunucunun dakikada bir yaptığı fiyat yazımı zincirin saatini de ilerletir. Sunucu kapalıyken paketler eskir ve işlemler `StalePrice` ile geri döner.

**RPC eşzamanlı istekleri sınırlar.** Kısa sürede çok istek gelince 429 döner. Sunucu aynı anda yapılan çağrıları tek JSON-RPC paketinde toplar, son bloğu birkaç saniye yeniden kullanır ve reddedilen isteği bekleyerek tekrarlar. Arayüzde de toplu okuma (Multicall3, adresi dağıtım dosyasında) ve seyrek yoklama kullanılmalı. `forge script` bu yüzden yarıda kalabilir: dağıtım `--slow --compute-units-per-second 15` ile, kesilirse `--resume` ile sürdürülür. Tohumlama için `contracts/script/seed-sequential.sh` var, işlemleri tek tek gönderir.

## Sunucu yayını

Sunucu Dokploy'da (panel.solvador.com), "Carry Trade" projesinin `production` ortamında `carrytrade-server` uygulaması olarak çalışır ve L1'e bağlıdır.

| | |
| --- | --- |
| API | `https://api.carrytrade.fi` |
| Explorer | `https://api.carrytrade.fi/explorer` |
| Cüzdan ve arayüz için RPC | `https://api.carrytrade.fi/rpc` |
| DNS | `api.carrytrade.fi` Cloudflare üzerinden 35.158.13.211 adresindeki sunucuya gider |
| Yedek adres | `https://carrytrade-server-dohu0o-b2eb86-35-158-13-211.sslip.io` aynı uygulamaya gider, Cloudflare'den geçmez |
| Kaynak | Bu deponun `main` dalı, `server/Dockerfile`, derleme bağlamı depo kökü |
| Kalıcı veri | `carrytrade-server-data` diski, `/data` altında SQLite dosyası |
| Ayarlar | `server/.env.example` içindeki değişkenler Dokploy'un ortam değişkenlerinde durur |

Yeni sürüm için `main` dalına gönderdikten sonra Dokploy'da "Deploy" yeterlidir. Otomatik yayın açık değildir.

Aynı anahtarlarla ikinci bir sunucu çalıştırılmamalı. İkisi de fiyat yazıp likidasyon göndermeye çalışır ve işlem sıra numaraları çakışır. Yerelde denemek için yerel zincir kullanılır ya da `LIQUIDATOR_KEY` boş bırakılır ve `PRICE_PUSH_INTERVAL_MS=0` verilir.

Arayüz API'ye doğrudan bu adresten bağlanır, CORS her kaynağa açıktır. Cüzdana eklenecek ağın ve viem istemcisinin RPC adresi olarak düğümün kendi adresi yerine `/rpc` kullanılmalı: düğüm kısa sürede gelen çok isteği 429 ile reddeder, `/rpc` istekleri tek tek pakete toplar, reddedileni tekrarlar ve değişmeyen yanıtları bellekten verir. `/explorer` altındaki sayfalar blokları, işlemleri ve adresleri L1'in RPC'sinden okur.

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

## Sonraki sürüm sözleşmeleri

Üçü de demo sözleşmelerinin yanına eklenir, hiçbirinin yerine geçmez. `script/DeployNext.s.sol` ile dağıtılır.

| Sözleşme | Görevi |
| --- | --- |
| `GuaranteeVault` | İhraççı teminatları ve sigorta fonu. Kötü borcu borç verenlerden önce karşılar |
| `IndexVault` | Carry endeksi. Faiz tokenı sepetini tek pay tokenında tutan ERC-4626 kasa |
| `Gateway` | Dışarıdan gelen tokenların geçtiği kapı. Basım limitini ve günlük giriş hızını uygular |

**GuaranteeVault.** `MarketEngine.setGuaranteeVault` ile bağlanır. Bağlanmazsa motor demodaki gibi davranır. Bağlanınca:

- Biriken faizdeki protokol payının beşte biri kasaya arz payı olarak yazılır. `harvest` bunu sigorta bakiyesine çevirir, herkes çağırabilir.
- Her likidasyonda primin beşte biri sigorta fonuna gider. Likidatör bunu geri ödemenin üstüne borç birimi olarak öder. %8 primde likidatöre %6,4 kalır.
- Teminat bittiği halde borç kaldıysa önce sigorta fonu öder, yalnızca karşılanamayan kısım borç verenlere yansır.
- Kasa hata verirse likidasyon durmaz, hiçbir şey karşılanmamış sayılır.

Teminat 30 gün bekledikten sonra çekilir. Teminata karşı talep 7 günlük itiraz süresinden sonra herkes tarafından uygulanabilir, kesilen tutar sigorta fonuna geçer.

**IndexVault.** Varlığı WUSDC. `deposit` parayı ağırlıklara göre SwapPool'da faiz tokenlarına çevirir ve takas ücretinden sonra eklenen değer kadar pay basar, giriş maliyetini giren öder. `redeem` her tokenın aynı dilimini satar, `redeemInKind` tokenların kendisini verir. `mint` ve `withdraw` kapalıdır (`maxMint` ve `maxWithdraw` 0 döner). Yıllık %0,5 yönetim ücreti pay basılarak alınır. Ağırlık değişikliği 48 saat bekler, yeniden dengeleme ayda bir ya da bir ağırlık 5 puan sapınca yapılabilir, tek para birimi %40'ı geçemez.

**Gateway.** ICTT uzak sözleşmesi tokenı kullanıcıya değil kapıya teslim eder. Kapı `Registry.consume` dener. Tutarsa token sahibine gider, tutmazsa karantinada bekler. Bekleyen transfer limit açılınca `claim` ile alınır ya da sahibi `bridgeBack` ile geri yollar.

Bu üç sözleşmede dokümanlara eklenen kararlar:

1. **Primin payı borç biriminde alınır.** Teknik tasarımdaki örnekte pay teminat tokenından ayrılıyor gibi anlatılıyor. Sigorta bakiyesi mimari dokümanda borç birimi başına tutulduğu ve kötü borç borç biriminde ödendiği için pay likidatörden borç birimi olarak alınır. Likidatörün net primi aynı.
2. **Kesinti sigorta fonuna gider.** Teminat WUSDC'dir, kesilen tutar WUSDC sigorta bakiyesine yazılır. Yen piyasasındaki açığı karşılamak için elle çevrilmesi gerekir.
3. **Otomatik kesinti yok.** Karşılıksız basımın zincirde kendiliğinden doğrulanması bir rezerv kanıtı beslemesi ister, o tanımlı değil. Talebi yönetim ya da `AUDITOR` rolü açar.
4. **Basımda teminat denetimi bağlı değil.** `GuaranteeVault.isBonded` görünümü var, `Registry.consume` ona bakmıyor.
5. **Endekste bileşen çıkarılmaz.** Ağırlığı sıfıra çekilir, sonraki dengeleme satar. Dengeleme tek seferde yapılır, parçalara bölünmez: havuz fiyatı oracle'dan aldığı için işlem büyüklüğü fiyatı oynatmaz.
6. **Endeksin ilk yatırımı ekipten gelmeli ve içeride kalmalı.** Boş bir kasaya yapılan ilk yatırım, önceden kasaya token gönderen birine karşı korumasızdır. `depositWithUpdate` içindeki `minShares` kullanıcıyı korur.
7. **Kapı yalnızca kendisine adreslenen transferi sınırlar.** Standart ICTT uzak sözleşmesi bir adrese düz gönderimi de kabul eder ve o yol kapıdan geçmez. Kapatmak için uzak sözleşmenin yalnızca kapıya teslim edecek şekilde özelleştirilmesi gerekir. Bu sözleşmenin tek başına uygulayamayacağı bir kural.
8. **ICTT arayüzü repoda elle yazıldı.** `src/interfaces/IICTT.sol` içindeki iki arayüz ICTT'dekilerin karşılığıdır. İmzalar ve alan sırası `ava-labs/icm-services` ile karşılaştırıldı, gerçek bir uzak sözleşmeye karşı Fuji'de denenmedi.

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

**Gas.** `open` ve `close` için cüzdanın tahminine pay eklenmeli (yukarıda "Canlı zincir"). viem ile `estimateContractGas` sonucunun 1,5 katı ve 100 bin fazlası `gas` olarak verilir.

**Zincir tanımı.**

```ts
const d = getDeployment(818718);
const chain = carrywallChain({ id: 818718, rpcUrl: "<RPC>", multicall3: d.multicall3 });
```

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

Paketin zaman damgası son bloğun gerisinde kalabildiği için arayüz paketi işlemden hemen önce almalı, saklayıp sonra kullanmamalı.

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
- **Likidasyon primi.** GuaranteeVault bağlı değilken tamamı likidatöre gider.
- **Kötü borç.** Yalnızca o piyasanın borç verenlerine yansır. Bir piyasanın arzının tamamına yakını silinirse pay oranı bozulur ve piyasa yeni arza kapanabilir.
- **Toz pozisyon.** Tek likidasyonda borcun en fazla yarısı kapanır, çok küçük bir borcun yarısı sıfıra yuvarlanır.
- **Canlı mod.** Fiyat sağlayıcı bağlı değil. `MODE=live` yolu yalnızca biçim olarak hazır.
- **Statik analiz.** Slither 0.11.6 çalıştırıldı. Yüksek önemde tek bulgu `IndexVault` içindeki pay hesabı: değer takaslardan önce ve sonra okunuyor. Fonksiyon yeniden giriş kilidinin arkasında ve çağrılan sözleşmeler sabit, bu yüzden bilinçli bırakıldı. Orta ve düşük bulgular zaman damgası ve sıfır eşitliği denetimleri, kilitli fonksiyonlarda güvenilen sözleşme çağrıları ve kısmen kullanılan dönüş değerleri. Bağımsız denetim yapılmadı.
- **Lisans.** Seçilmedi. Kaynak dosyalarda `UNLICENSED` yazıyor.
