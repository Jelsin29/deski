# Deski

Electron masaüstü arayüzü ve yerel FastAPI servisiyle geliştirilen bir ekip projesi.
Arayüzde sohbet, belge ekleme, geçmiş ve sağlayıcı ayarları bulunur. Hızlı deneme
için sahte API modu kullanılır; gerçek backend için profil yetkilendirmesinin
masaüstü uygulamasına bağlanması henüz tamamlanmadı.

## Hızlı kurulum: demo

Node.js **22** ve npm **10** kurulu olmalı. Repo kökünde:

```sh
npm ci
npm run dev:fake
```

İlk açılışta Electron paketi kendi çalıştırılabilir dosyasını indirebilir.
Arayüz derlenip açılır; yanıtlar demo verisidir. Değişikliklerden sonra
uygulamayı kapatıp komutu yeniden çalıştırın.

## Backend geliştirme

Python **3.12** ve [uv](https://docs.astral.sh/uv/) gerekir. Ayrı terminalde:

```sh
cd apps/backend
uv sync --locked
uv run --locked uvicorn app.main:app --host 127.0.0.1 --port 8000
```

`http://127.0.0.1:8000/api/v1/health` sağlık kontrolüdür; API belgeleri
`http://127.0.0.1:8000/docs` adresindedir. Gerçek sohbet ve veri işlemleri
profil bearer anahtarı gerektirir. Kurulum ve güvenlik ayrıntıları için
[backend rehberine](apps/backend/README.md) bakın. `npm run dev` iki geliştirme
sürecini birlikte başlatır, ancak masaüstü henüz bu anahtarı sağlamaz.

## Kontroller

```sh
npm run typecheck:api
npm run typecheck
npm run test:coverage
npm run build
cd apps/backend && uv run --locked pytest && uv run --locked ruff check .
```

GitHub Actions her push ve PR için build, test, tip, kapsam ve Ruff kontrollerini
çalıştırır. Yerel SonarQube taraması için [kalite rehberine](docs/quality.md)
bakın.

## Proje yapısı

- `apps/desktop`: Electron ana süreç, dar preload köprüsü ve TypeScript arayüz.
- `apps/backend`: FastAPI, servisler, yerel SQLite ve sağlayıcı adaptörü.
- `packages/api-types`: OpenAPI'den üretilen ortak tipler.
- `docs`: [mimari](docs/architecture.md), [geliştirme araçları](docs/development-tooling.md)
  ve [katkı akışı](CONTRIBUTING.md).

Masaüstü için otomatik backend başlatma ve profil anahtarı iletimi henüz yok.
Kurulum paketi ve imzalama da hazır değil. AI kullanım notları
[burada](docs/ai-usage.md); Windows ve Linux masaüstü çalıştırması henüz
doğrulanmadı.
