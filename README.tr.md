# Havuz

[English](README.md) · **Türkçe**

Arkadaş gruplarının hangi oyunu oynayacağına karar vermesini kolaylaştıran bir site.

**Canlı site:** https://havuz-plwv.onrender.com (ücretsiz planda çalıştığı için ilk açılış yavaş olabilir)

## Sorun

42 İstanbul'daki arkadaşlarım ne oynayacaklarına bir türlü karar veremiyordu. Herkes aynı anda bir fikir söylüyor, ortaya bir karar çıkmıyordu.

## Nasıl çalışıyor?

1. Takma adını yaz ve bir oda aç.
2. Oda linkini arkadaşlarınla paylaş.
3. Herkes ortak havuza oyun ekler ve beğendiklerine oy verir.
4. Odayı açan kişi seçimi başlatır: rastgele çekiliş ya da en çok oy alan oyun.

Seçim için odada en az 2 kişi, havuzda da en az 2 farklı kişinin oyunu olmalı.

## Özellikler

- Davet linkiyle girilen ayrı odalar
- Odada kimlerin olduğunu anlık gösteren liste
- Mobil uyumlu tasarım
- Aktif kullanıcıları ve odaları gösteren, anahtarla korunan özel istatistik sayfası

## Teknolojiler

- Harici paket kullanmayan Node.js sunucusu
- Sade HTML, CSS ve JavaScript
- Render üzerinde yayında

Yapay zekâ araçlarının yardımıyla geliştirildi.

## Bilgisayarında çalıştırma

Node.js 20 veya üzeri gerekir.

```bash
node server.js
```

Ardından http://localhost:3000 adresini aç.

## Bilinen sınırlar

Veriler tek bir dosyada tutuluyor. Ücretsiz planda sunucu yeniden başlayınca odalar silinebilir.
