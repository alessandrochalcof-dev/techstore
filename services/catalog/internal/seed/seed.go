// Package seed carga 30 productos de ejemplo de forma idempotente (por SKU).
package seed

import (
	"context"

	"github.com/jackc/pgx/v5/pgxpool"
)

type item struct {
	SKU, Name, Description, Category, Brand string
	PriceCents                              int
}

// Precios en céntimos (USD). Imágenes: placeholder neutro por SKU.
var Catalog = []item{
	{"LAP-MBA-M3-13", "MacBook Air 13\" M3 8GB/256GB", "Portátil ultraligero con chip M3, pantalla Liquid Retina de 13,6\" y hasta 18 h de batería.", "laptops", "Apple", 109900},
	{"LAP-XPS-13-9340", "Dell XPS 13 9340", "Intel Core Ultra 7, 16 GB LPDDR5x, SSD 512 GB, pantalla InfinityEdge 13,4\" FHD+.", "laptops", "Dell", 129900},
	{"LAP-TP-X1C-G12", "Lenovo ThinkPad X1 Carbon Gen 12", "Portátil empresarial de 1,09 kg con Core Ultra 7, 32 GB RAM y teclado legendario.", "laptops", "Lenovo", 189900},
	{"LAP-ROG-G14-2024", "ASUS ROG Zephyrus G14 (2024)", "Ryzen 9 8945HS, RTX 4070, pantalla OLED 3K 120 Hz en un chasis de 1,5 kg.", "laptops", "ASUS", 199900},
	{"LAP-HP-SPX-14", "HP Spectre x360 14", "Convertible 2 en 1 con pantalla OLED 2,8K táctil y lápiz incluido.", "laptops", "HP", 149900},
	{"PHN-IP15-128", "iPhone 15 128GB", "Pantalla Super Retina XDR de 6,1\", Dynamic Island, cámara de 48 MP y USB-C.", "smartphones", "Apple", 79900},
	{"PHN-SGS24-256", "Samsung Galaxy S24 256GB", "Snapdragon 8 Gen 3, pantalla AMOLED 120 Hz de 6,2\" y funciones Galaxy AI.", "smartphones", "Samsung", 85999},
	{"PHN-PX8-128", "Google Pixel 8 128GB", "Chip Tensor G3, la mejor cámara computacional y 7 años de actualizaciones.", "smartphones", "Google", 69900},
	{"PHN-OP12-256", "OnePlus 12 256GB", "Snapdragon 8 Gen 3, carga rápida de 80 W y cámara Hasselblad.", "smartphones", "OnePlus", 79999},
	{"PHN-XRN13P-256", "Xiaomi Redmi Note 13 Pro 256GB", "Cámara de 200 MP, AMOLED 120 Hz y carga de 67 W a precio de gama media.", "smartphones", "Xiaomi", 34999},
	{"TAB-IPAD-AIR-M2", "iPad Air 11\" M2 128GB", "Chip M2, compatible con Apple Pencil Pro y Magic Keyboard.", "tablets", "Apple", 59900},
	{"TAB-SGT-S9FE", "Samsung Galaxy Tab S9 FE", "Tablet de 10,9\" resistente al agua (IP68) con S Pen incluido.", "tablets", "Samsung", 44999},
	{"AUD-SNY-WH1000XM5", "Sony WH-1000XM5", "Auriculares inalámbricos con la mejor cancelación de ruido y 30 h de batería.", "audio", "Sony", 39999},
	{"AUD-APP-AIRPODS-P2", "AirPods Pro (2.ª gen) USB-C", "Cancelación activa de ruido, audio espacial y estuche MagSafe.", "audio", "Apple", 24900},
	{"AUD-BOSE-QCU", "Bose QuietComfort Ultra Earbuds", "Earbuds con audio inmersivo y cancelación de ruido CustomTune.", "audio", "Bose", 29900},
	{"AUD-JBL-CHG5", "JBL Charge 5", "Altavoz Bluetooth portátil IP67 con 20 h de reproducción y powerbank.", "audio", "JBL", 17995},
	{"MON-LG-27GP850", "LG UltraGear 27GP850-B", "Monitor gaming 27\" QHD Nano IPS a 180 Hz, 1 ms, G-Sync compatible.", "monitores", "LG", 34999},
	{"MON-DELL-U2723QE", "Dell UltraSharp U2723QE", "Monitor 27\" 4K IPS Black con hub USB-C de 90 W para productividad.", "monitores", "Dell", 57999},
	{"MON-SAM-ODG7-32", "Samsung Odyssey G7 32\"", "Monitor curvo 1000R 4K a 144 Hz con HDR600.", "monitores", "Samsung", 69999},
	{"PER-LOG-MXM3S", "Logitech MX Master 3S", "Ratón ergonómico silencioso de 8000 DPI con desplazamiento MagSpeed.", "perifericos", "Logitech", 9999},
	{"PER-LOG-MXKEYS-S", "Logitech MX Keys S", "Teclado inalámbrico retroiluminado multidispositivo con teclas Smart.", "perifericos", "Logitech", 10999},
	{"PER-KEY-K2-V2", "Keychron K2 V2 (switches Brown)", "Teclado mecánico 75% inalámbrico compatible con Mac y Windows.", "perifericos", "Keychron", 8999},
	{"PER-RZR-DAV3P", "Razer DeathAdder V3 Pro", "Ratón gaming inalámbrico de 63 g con sensor Focus Pro 30K.", "perifericos", "Razer", 14999},
	{"CMP-RTX-4070S", "NVIDIA GeForce RTX 4070 SUPER 12GB", "Tarjeta gráfica para gaming 1440p con DLSS 3 y trazado de rayos.", "componentes", "NVIDIA", 59999},
	{"CMP-AMD-R7-7800X3D", "AMD Ryzen 7 7800X3D", "Procesador de 8 núcleos con 3D V-Cache, el referente para gaming.", "componentes", "AMD", 44900},
	{"CMP-SSD-SAM-990P-2T", "Samsung 990 PRO 2TB NVMe", "SSD PCIe 4.0 con hasta 7450 MB/s de lectura secuencial.", "componentes", "Samsung", 17999},
	{"CMP-RAM-COR-32-D5", "Corsair Vengeance 32GB DDR5-6000", "Kit 2x16 GB DDR5 CL30 optimizado para AMD EXPO e Intel XMP.", "componentes", "Corsair", 10999},
	{"WEA-AW-S9-45", "Apple Watch Series 9 45mm", "Chip S9, gesto de doble toque y pantalla de 2000 nits.", "wearables", "Apple", 42900},
	{"WEA-GAR-FR265", "Garmin Forerunner 265", "Reloj de running con pantalla AMOLED, GPS multibanda y métricas de entrenamiento.", "wearables", "Garmin", 44999},
	{"GAM-SNY-PS5-SLIM", "PlayStation 5 Slim", "Consola con SSD de 1 TB, lector de discos y mando DualSense.", "gaming", "Sony", 49999},
}

// Products inserta los productos que falten; devuelve cuántos se insertaron.
func Products(ctx context.Context, db *pgxpool.Pool) (int, error) {
	tx, err := db.Begin(ctx)
	if err != nil {
		return 0, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	inserted := 0
	for _, p := range Catalog {
		tag, err := tx.Exec(ctx, `
			INSERT INTO products (sku, name, description, category, brand, price_cents, image_url)
			VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT (sku) DO NOTHING`,
			p.SKU, p.Name, p.Description, p.Category, p.Brand, p.PriceCents,
			"https://placehold.co/600x400?text="+p.SKU)
		if err != nil {
			return 0, err
		}
		inserted += int(tag.RowsAffected())
	}
	return inserted, tx.Commit(ctx)
}
