# Mizân

Mizân, Borsa İstanbul hisselerini araştırmak için geliştirilmiş bir web ve Android uygulamasıdır. Fiyat grafikleri, teknik göstergeler, izleme listesi, şirket haberleri ve değerleme çarpanlarını bir araya getirir.

## Kurulum ve çalıştırma

Node.js 22 veya üzeri gerekir.

```sh
npm ci
```

Proje kökünde `.env` dosyası oluşturun. `.env.example` içindeki boş değişkene kendi DataCedar anahtarınızı yazarak kaydedin:

```dotenv
DATACEDAR_API_KEY=
```

Anahtarınızı paylaşmayın veya Git'e eklemeyin. Ardından uygulamayı başlatın:

```sh
npm start
```

Terminalde gösterilen yerel adresi tarayıcıda açın. Veri erişimi ilgili sağlayıcının erişilebilirliğine ve kendi hesabınızın yetkilerine bağlıdır.

## Android

Android Studio, uygun Android SDK ve Java geliştirme ortamını kurun. Web dosyalarını hazırlayıp Capacitor projesini eşitleyin, ardından Android Studio'da açın:

```sh
npm run android:sync
npm run android:open
```

Android Studio üzerinden cihazda çalıştırabilir veya APK derleyebilirsiniz. Android hazırlama işlemi DataCedar anahtarını istemci paketine dahil eder; kişisel anahtar içeren APK'yı herkese açık dağıtmayın. `dist/`, Android derleme çıktıları ve oluşturulan `assets/public` kopyaları kaynak dağıtımına dahil değildir.

## Testler ve veriler

```sh
node --test test/*.test.js
```

DataCedar, İş Yatırım, Borsa İstanbul, KAP ve Google News üzerinden erişilen içerikler ilgili veri kaynaklarının kendi kullanım koşullarına tabidir. Bu depo gerçek sağlayıcı verisi veya gerçek haber arşivi içermez. `test/fixtures/` altındaki örnekler ve testlerdeki sağlayıcı yanıtları, biçimi ve test ilişkilerini koruyan uydurma verilerdir; piyasa verisi olarak kullanılmamalıdır.

Mizân ve sunduğu bilgiler yatırım tavsiyesi değildir. Yatırım kararlarınızı kendi değerlendirmenizle verin.

## Lisans

Kod MIT lisansı ile sunulur; bkz. [LICENSE](LICENSE). Telif sahibi: AhmetEfe-16 (2026). Bu lisans üçüncü taraf verilerine kullanım veya yeniden dağıtım hakkı vermez.
