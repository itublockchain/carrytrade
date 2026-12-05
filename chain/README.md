# Zincir kurulumu

Sözleşmelerden önce L1'in kendisi kurulur. Buradaki kararların çoğu sonradan değiştirilemez. Adımlar kod mimarisi dokümanındaki sırayı izler. Bu repodan çalıştırılan kısım 9. adımdan başlar, ondan öncesi Builder Console, `platform-cli` ve ICTT ile yapılır.

Bu dosyadaki Avalanche ayrıntıları 5 Aralık 2026'da Avalanche dokümanlarından ve repolarından derlendi, Fuji'de denenmedi. Kaynağından teyit edilemeyenler (doğrulanmadı) diye işaretli.

## Yapılan kurulum

5 Aralık 2026'da Builder Console'un tek tıklık kurulumu (Basic Setup) ile bir L1 açıldı. Bu yol cüzdan ve musluk istemedi, yalnızca Builder Hub girişi.

| | |
| --- | --- |
| Ad, zincir kimliği | Carrywall, 818718 |
| Yerel para | USDC, sahibine 1 milyon başlangıç arzı |
| Sahip | Dağıtım cüzdanı. Native Minter ve dağıtım izin listesinin yöneticisi |
| Açık precompile'lar | Native Minter, Interoperability (Warp ve TeleporterMessenger), Contract Deployer Allow List |
| Validator yönetimi | Proof of Authority. Yönetici sözleşme C-Chain'de: `0x7f9b258397f0b283c0b52c4da110b1d3037ab18c` |
| Düğüm | Barındırılan, 12 Aralık 2026'da kapanır |
| Subnet | `22tGvVfYA5p18tvAdu6GENPPqeKaZBJpKG4GyEGVD3Q6s5fppX` |
| Blockchain | `28PcrBUQ38uwtavwUsreMP6B1SHeJ3uUZZG3sULFA9xju8Kp5w` |

Teknik tasarımdan iki fark: validator yöneticisi L1'in üstünde değil C-Chain'de duruyor, ve tek tıklık kurulum zincir kimliğini kendisi atıyor. İkisi de gelişmiş kurulumla ("Configure it yourself") değiştirilebilir.

Sözleşmeler `Deploy.s.sol` ile dağıtıldı, `seed-sequential.sh` ile tohumlandı. USDC'nin C-Chain'den ICTT ile gelmesi ve aktarıcı henüz yok: zincirdeki USDC genesis arzıdır. Köprü kurulurken `NativeTokenRemote` için `initialReserveImbalance` bu 1 milyon olmalı ve aynı miktar evde teminat olarak yatırılmalı.

Anahtarlar repoya girmeyen `.env.fuji` dosyasında, sunucunun ayarları `server/.env` içinde durur.

Düğüm kapanınca zincir durur. Yeni bir L1 açıp `Deploy.s.sol` ve tohumlamayı yeniden çalıştırmak birkaç dakika sürer. Aynı dağıtım cüzdanı kullanılırsa sözleşme adresleri aynı çıkar, zincir kimliği ve RPC adresi değişir.

## Kim ne yapar

L1 kurulumu terminalden baştan sona yapılamıyor. Bazı adımlar bir hesap ya da tarayıcı ister.

| İş | Nasıl | İnsan gerekir mi |
| --- | --- | --- |
| Builder Hub hesabı | Google, GitHub ya da e-posta koduyla giriş | Evet |
| Fuji AVAX | Builder Hub musluğu, giriş ister. Zincir başına günde 0,5 AVAX (C-Chain ve P-Chain ayrı) | Evet |
| Test USDC | faucet.circle.com, reCAPTCHA var. Adres başına 2 saatte 20 USDC | Evet |
| Validator düğümü | Builder Console'un ücretsiz barındırılan test düğümü (giriş ister, hesap başına 3 düğüm) ya da kendi makinede `avalanchego` | Barındırılan için evet |
| Subnet, zincir, L1'e çevirme | Builder Console (her adım cüzdan imzası) ya da `platform-cli` | CLI ile hayır |
| Validator yöneticisi, ICTT, bizim sözleşmeler | Foundry ile, özel anahtarla | Hayır |
| Aktarıcı | Builder Console'un barındırılan aktarıcısı (giriş ister) ya da kendi makinede | Barındırılan için evet |

Dikkat edilecekler:

- **Barındırılan düğüm ve aktarıcı geçicidir.** Aktarıcı 3 gün sonra kapanır. Düğüm için dokümanlar 3 gün, Console'un kendi kodu 7 gün diyor, 3 güne göre planlanmalı. L1 demo gününden en fazla iki gün önce kurulmalı ya da düğüm kendi makinede çalıştırılmalı.
- **Aktarıcının macOS dağıtımı yok.** 1.8.0 sürümünden beri yalnızca Linux ikilisi ve Docker imajı yayımlanıyor. Bu makinede Docker olmadığı için ya barındırılan aktarıcı kullanılır ya da kaynaktan derlenir (Go ve C derleyicisi ister).
- **CLI.** Güncel araç `platform-cli`, yalnızca P-Chain işlemlerini yapar. Eski `avalanche` CLI bakım modunda, Fuji'nin güncel sürümüyle çalışıp çalışmadığı belli değil (doğrulanmadı).
- **AVAX.** Validator başına ayda yaklaşık 1,33 AVAX, günde 0,044 AVAX. Birkaç günlük demo için 0,5 ile 1 test AVAX yeter.
- **ICTT'nin yeri.** `ava-labs/icm-contracts` arşivlendi, sözleşmeler `ava-labs/icm-services` altında. Builder Console Solidity 0.8.25 ve OpenZeppelin 5.0.2 kullanan sürümü dağıtıyor.

## Genesis kararları

| Ayar | Değer | Not |
| --- | --- | --- |
| Sanal makine | Subnet-EVM | |
| Yerel token | USDC, 18 ondalık | Başlangıç arzı ICTT uzak sözleşmesinin başlangıç miktarıyla aynı olmalı |
| Native Minter | Açık | ICTT uzak sözleşmesi gas tokenını bununla basar |
| Sözleşme dağıtım izin listesi | Açık | Dağıtım cüzdanı genesis'te listede olmalı |
| İşlem izin listesi | Kapalı | Zincir herkese açık |
| Yönetici | Önce dağıtım cüzdanı, sonra Safe | |

Sözleşmeler `evm_version = "shanghai"` ile derlenir (`contracts/foundry.toml`). Fuji'de Durango'dan Helicon'a kadar bütün yükseltmeler etkin ve yeni zincir bunları genesis'ten devralır, yani Cancun opcode'ları da var. ICTT sözleşmeleri de `shanghai` hedefler.

Genesis'te ayrıca gerekenler:

- `warpConfig` (ICM için) ve `alloc` içinde önceden dağıtılmış TeleporterMessenger. Builder Console'un genesis aracı ikisini de koyar. Sonradan dağıtmak, izin listesi açık bir zincirde anahtarsız bir adresin listeye eklenmesini gerektirir.
- Precompile anahtarları `contractDeployerAllowListConfig` ve `contractNativeMinterConfig`, her biri `blockTimestamp` ve `adminAddresses` ile. `txAllowListConfig` yazılmazsa işlem izin listesi kapalı kalır.

Dağıtım izin listesi işlemi başlatan adrese (`tx.origin`) bakar. Listede olan bir cüzdanın çağırdığı fabrika sözleşmesi de sözleşme oluşturabilir.

## Adımlar

| Sıra | Nerede | Ne yapılır |
| --- | --- | --- |
| 1 | Builder Console ya da `platform-cli` | Subnet oluşturulur |
| 2 | Aynı | Zincir oluşturulur, yukarıdaki genesis ile |
| 3 | Builder Console ya da kendi makine | Validator düğümü ayağa kalkar |
| 4 | Builder Console ya da `platform-cli` | Subnet L1'e çevrilir, validator yöneticisi dağıtılır ve başlatılır |
| 5 | Fuji C-Chain | Test USDC'si için `ERC20TokenHome` dağıtılır (`tokenDecimals` 6) |
| 6 | L1 | `NativeTokenRemote` dağıtılır, adresi Native Minter'da `setEnabled` ile yetkilendirilir |
| 7 | İki zincir | Uzak sözleşmede `registerWithHome`, evde `approve` ve `addCollateral` |
| 8 | Sunucu ya da Builder Console | C-Chain ile L1 arasında ICM aktarıcısı çalıştırılır, adresi iki zincirde fonlanır |
| 9 | L1 | `Deploy.s.sol` |
| 10 | L1 | `Seed.s.sol` |
| 11 | Sunucu | `server` başlatılır |
| 12 | L1 | `DeployNext.s.sol` (isteğe bağlı), `Handover.s.sol`, sonra dağıtım cüzdanı izin listesinden çıkarılır |

5 ile 7 arası Avalanche Academy'nin "ERC-20 to Native Token Bridge" dersinde Builder Console üzerinden adım adım anlatılıyor.

`NativeTokenRemote` için iki ayrıntı:

- `initialReserveImbalance` sıfır olamaz, sözleşme reddeder. Değer 18 ondalıklıdır ve genesis'te dağıtılan yerel arza eşit olmalıdır. Aynı miktarın 6 ondalıklı karşılığı evde teminat olarak yatırılmadan köprü çalışmaz.
- `NativeTokenRemote` sarılmış yerel token arayüzünü de taşır (`deposit`, `withdraw`). Ayrıca `WrappedNativeToken` sözleşmesi de var ve Console onu genesis'e koyabiliyor. İkisinden biri `WUSDC` olarak verilebilir.

### 9. Dağıtım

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

### 10. Tohumlama

```sh
SEED_LIQUIDATOR=<likidatör adresi> \
  forge script script/Seed.s.sol --rpc-url $RPC_URL --broadcast --private-key $DEPLOYER_KEY
```

Varsayılan miktarlar dağıtım cüzdanında 360.000 yerel USDC ister. Miktarlar `SEED_` değişkenleriyle küçültülür, liste betiğin başında.

**Musluk sınırı.** Circle'ın musluğu adres başına 2 saatte 20 USDC verir. Teknik tasarımdaki 10.000 USDC'lik demo pozisyonu ve bu betiğin varsayılanları musluk parasıyla karşılanamaz. İki yol var:

- Demo miktarlarını musluk parasına göre küçültmek. Örneğin 100 USDC özsermaye, havuzlara ve borç havuzlarına birkaç yüz USDC.
- Fuji C-Chain'de kendi test USDC'mizi (6 ondalıklı bir ERC-20) dağıtıp ICTT evini ona bağlamak. Bu durumda istenen kadar basılır, C-Chain bağlantısı yine gerçektir.

Hangisinin seçileceği demo planını etkiler, karar ekipte.

Lira tokenının günlük giriş limiti 4 milyon token (100 bin dolar). Tohumlama bu limiti ilk gün doldurur. Aynı gün daha fazla basılacaksa `Registry.setCaps` ile limit artırılır.

### 11. Sunucu

`server/.env` içinde `RPC_URL`, `CHAIN_ID`, `PRICE_SIGNER_KEY`, `LIQUIDATOR_KEY`, `ADMIN_TOKEN`. İki anahtar ayrıdır ve repoya girmez. Fiyat imzalayan anahtarın zincirde bakiyesi olmaz. Likidatör anahtarı gas için yerel USDC'ye ve likidasyon için fonlama birimlerine ihtiyaç duyar, `Seed.s.sol` bunu `SEED_LIQUIDATOR` ile verir.

Sunucu başlarken `PRICE_SIGNER_KEY` adresinin PriceModule'de tanımlı olduğunu denetler. Tanımlı değilse açılmaz ve ne yapılacağını söyler.

### Sonraki sürüm sözleşmeleri

Yetki devrinden önce, dağıtım cüzdanı hâlâ `OWNER` iken çalıştırılır.

```sh
CONNECT_GUARANTEE_VAULT=true \
  forge script script/DeployNext.s.sol --rpc-url $RPC_URL --broadcast --private-key $DEPLOYER_KEY
```

GuaranteeVault ve Gateway dağıtılır, Gateway'e `MINTER` rolü verilir. `INDEX_TOKENS` ve `INDEX_WEIGHTS` verilirse IndexVault da dağıtılır, en az üç para birimi ister. Değişkenler betiğin başında. Gateway'in yolları her köprülenen token için `Gateway.setRoute` ile ayrıca tanımlanır.

### 12. Yetki devri

```sh
SAFE=<Safe adresi> \
  forge script script/Handover.s.sol --rpc-url $RPC_URL --broadcast --private-key $DEPLOYER_KEY
```

`OWNER` ve `CURATOR` rolleri Registry ve PriceModule'de Safe'e geçer, dağıtım cüzdanı kendi rollerini bırakır. Bu adımdan sonra piyasa açmak, parametre değiştirmek ve fiyat imzacısı eklemek yalnızca Safe ile yapılır.

Betiğin yapmadığı iki şey:

- Dağıtım cüzdanının sözleşme dağıtım izin listesinden çıkarılması. İzin listesi precompile'ına (`0x0200000000000000000000000000000000000000`) yönetici adresinden `setNone(adres)` çağrısıdır. Bir yönetici kendini de çıkarabilir ve son yönetici için bir denetim yoktur: bütün yöneticiler çıkarılırsa liste ancak ağ yükseltmesiyle değiştirilebilir. Önce Safe `setAdmin` ile yönetici yapılır, dağıtım cüzdanı ondan sonra çıkarılır.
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
