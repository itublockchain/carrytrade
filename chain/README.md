# Zincir kurulumu

Sözleşmelerden önce L1'in kendisi kurulur. Buradaki kararların çoğu sonradan değiştirilemez. Adımlar kod mimarisi dokümanındaki sırayı izler. Bu repodan çalıştırılan kısım 6. adımdan başlar, ondan öncesi Builder Console ve ICTT ile yapılır.

Bu dosyadaki ICTT ve precompile ayrıntıları Avalanche dokümanlarından derlendi, Fuji'de denenmedi. Denenmemiş olanlar (doğrulanmadı) diye işaretli.

## Genesis kararları

| Ayar | Değer | Not |
| --- | --- | --- |
| Sanal makine | Subnet-EVM | |
| Yerel token | USDC, 18 ondalık | Başlangıç arzı ICTT uzak sözleşmesinin başlangıç miktarıyla aynı olmalı |
| Native Minter | Açık | ICTT uzak sözleşmesi gas tokenını bununla basar |
| Sözleşme dağıtım izin listesi | Açık | Dağıtım cüzdanı genesis'te listede olmalı |
| İşlem izin listesi | Kapalı | Zincir herkese açık |
| Yönetici | Önce dağıtım cüzdanı, sonra Safe | |

Sözleşmeler `evm_version = "shanghai"` ile derlenir (`contracts/foundry.toml`). L1'de Durango ve sonrası etkin olmalı (doğrulanmadı: Builder Console ile açılan yeni bir L1'de varsayılan olarak etkin olması beklenir).

## Adımlar

| Sıra | Nerede | Ne yapılır |
| --- | --- | --- |
| 1 | Builder Console | Fuji'de L1 açılır, yukarıdaki genesis ayarlarıyla |
| 2 | Fuji C-Chain | Test USDC'si için ICTT ev sözleşmesi dağıtılır |
| 3 | L1 | ICTT'nin yerel token uzak sözleşmesi dağıtılır, adresi Native Minter'a eklenir |
| 4 | İki zincir | Uzak sözleşme eve kaydedilir, başlangıç teminatı yatırılır |
| 5 | Sunucu | C-Chain ile L1 arasında ICM aktarıcısı çalıştırılır |
| 6 | L1 | `Deploy.s.sol` |
| 7 | L1 | `Seed.s.sol` |
| 8 | Sunucu | `server` başlatılır |
| 9 | L1 | `Handover.s.sol`, sonra dağıtım cüzdanı izin listesinden çıkarılır |

### 6. Dağıtım

```sh
cd contracts
PRICE_SIGNER=<sunucunun fiyat imzacı adresi> \
GUARDIAN=<duraklatma anahtarının adresi> \
FEE_RECIPIENT=<protokol payının gideceği adres> \
  forge script script/Deploy.s.sol --rpc-url $RPC_URL --broadcast --private-key $DEPLOYER_KEY
```

Betik bütün sözleşmeleri dağıtım cüzdanından doğrudan dağıtır, hiçbir sözleşme başka bir sözleşme tarafından oluşturulmaz. İzin listesinde yalnızca dağıtım cüzdanının olması yeter.

ICTT reposundaki sarılmış yerel token kullanılacaksa önce o dağıtılır ve adresi `WUSDC` değişkeniyle verilir. Verilmezse betik `src/tokens/WUSDC.sol` dağıtır, arayüzü aynıdır.

Adresler `packages/abi/addresses/<zincir kimliği>.json` dosyasına yazılır. Ardından:

```sh
pnpm abi          # ABI'leri ve adres modülünü yeniden üretir
git add packages/abi && git commit
```

Demo için `MAX_JUMP` varsayılanı 0,5'tir (tek güncellemede %50). Sahnede kur sert oynatılacağı için geniş tutulur. Gerçek sürüm değeri 0,05.

### 7. Tohumlama

```sh
SEED_LIQUIDATOR=<likidatör adresi> \
  forge script script/Seed.s.sol --rpc-url $RPC_URL --broadcast --private-key $DEPLOYER_KEY
```

Varsayılan miktarlar dağıtım cüzdanında 360.000 yerel USDC ister. Miktarlar `SEED_` değişkenleriyle küçültülür, liste betiğin başında.

**Musluk sınırı.** Circle'ın Fuji musluğu tek seferde küçük miktar verir (doğrulanmadı: güncel limit musluk sayfasından teyit edilmeli). Teknik tasarımdaki 10.000 USDC'lik demo pozisyonu ve bu betiğin varsayılanları musluk parasıyla karşılanamaz. İki yol var:

- Demo miktarlarını musluk parasına göre küçültmek. Örneğin 100 USDC özsermaye, havuzlara ve borç havuzlarına birkaç yüz USDC.
- Fuji C-Chain'de kendi test USDC'mizi (6 ondalıklı bir ERC-20) dağıtıp ICTT evini ona bağlamak. Bu durumda istenen kadar basılır, C-Chain bağlantısı yine gerçektir.

Hangisinin seçileceği demo planını etkiler, karar ekipte.

Lira tokenının günlük giriş limiti 4 milyon token (100 bin dolar). Tohumlama bu limiti ilk gün doldurur. Aynı gün daha fazla basılacaksa `Registry.setCaps` ile limit artırılır.

### 8. Sunucu

`server/.env` içinde `RPC_URL`, `CHAIN_ID`, `PRICE_SIGNER_KEY`, `LIQUIDATOR_KEY`, `ADMIN_TOKEN`. İki anahtar ayrıdır ve repoya girmez. Fiyat imzalayan anahtarın zincirde bakiyesi olmaz. Likidatör anahtarı gas için yerel USDC'ye ve likidasyon için fonlama birimlerine ihtiyaç duyar, `Seed.s.sol` bunu `SEED_LIQUIDATOR` ile verir.

Sunucu başlarken `PRICE_SIGNER_KEY` adresinin PriceModule'de tanımlı olduğunu denetler. Tanımlı değilse açılmaz ve ne yapılacağını söyler.

### Sonraki sürüm sözleşmeleri

Yetki devrinden önce, dağıtım cüzdanı hâlâ `OWNER` iken çalıştırılır.

```sh
CONNECT_GUARANTEE_VAULT=true \
  forge script script/DeployNext.s.sol --rpc-url $RPC_URL --broadcast --private-key $DEPLOYER_KEY
```

GuaranteeVault ve Gateway dağıtılır, Gateway'e `MINTER` rolü verilir. `INDEX_TOKENS` ve `INDEX_WEIGHTS` verilirse IndexVault da dağıtılır, en az üç para birimi ister. Değişkenler betiğin başında. Gateway'in yolları her köprülenen token için `Gateway.setRoute` ile ayrıca tanımlanır.

### 9. Yetki devri

```sh
SAFE=<Safe adresi> \
  forge script script/Handover.s.sol --rpc-url $RPC_URL --broadcast --private-key $DEPLOYER_KEY
```

`OWNER` ve `CURATOR` rolleri Registry ve PriceModule'de Safe'e geçer, dağıtım cüzdanı kendi rollerini bırakır. Bu adımdan sonra piyasa açmak, parametre değiştirmek ve fiyat imzacısı eklemek yalnızca Safe ile yapılır.

Betiğin yapmadığı iki şey:

- Dağıtım cüzdanının sözleşme dağıtım izin listesinden çıkarılması. İzin listesi precompile'ına (`0x0200000000000000000000000000000000000000`) yönetici adresinden yapılan bir çağrıdır (doğrulanmadı: çağrının adı ve bir yöneticinin kendini listeden çıkarıp çıkaramadığı).
- Örnek tokenların sahipliği. Basım yetkisi dağıtım cüzdanında kalır.

Demoda parametre değişiklikleri anında uygulanır. 48 saatlik zaman kilidi sonraki sürümde gelir.

## Ondalık tuzağı

USDC C-Chain'de 6, L1'in yerel tokenı 18 ondalıklıdır. ICTT farkı bir çarpanla kapatır.

- L1'deki her token 18 ondalıklıdır. `Registry.register` 18 ondalıklı olmayan tokenı reddeder. Sözleşmelerin hiçbiri ondalık dönüşümü yapmaz.
- Dönüşte toz kalabilir. 18 ondalıklı bir miktar 6 ondalığa bölünürken son 12 hane kaybolur. Köprü ekranı çıkış miktarını 6 haneye yuvarlamalı.

## Uçtan uca deneme

Dağıtımdan sonra, sahneden önce:

1. C-Chain'den USDC getir.
2. Pozisyon aç.
3. Kuru oynat (`POST /admin/fx`).
4. Likidasyonu izle.
5. Pozisyonu kapat.
6. USDC'yi C-Chain'e geri götür.

2 ile 5 arası `server/test/e2e.test.ts` içinde yerel zincirde otomatik koşuyor. 1 ve 6 ICTT'ye bağlı, yalnızca Fuji'de denenebilir.
