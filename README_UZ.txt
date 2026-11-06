TELEFON OMBOR — 1-BOSQICH

Bu dastur Android telefonning o‘zida ishlaydi. Telefon kamerasi shtrix-kodni o‘qiydi.
Mahsulotlar va harakatlar data.json faylida saqlanadi.

TERMUXDA O‘RNATISH:
1. Termuxni oching.
2. Quyidagilarni ketma-ket kiriting:

pkg update -y
pkg install nodejs-lts unzip -y

3. ZIP faylni telefonning Download papkasiga joylang.
   Termuxda:
termux-setup-storage
cp /sdcard/Download/telefon_ombor.zip ~/
cd ~
unzip telefon_ombor.zip
cd telefon_ombor
npm install
npm start

4. Chrome brauzerda oching:
http://127.0.0.1:3000

5. Chrome kamera ruxsatini so‘rasa, Allow bosing.
   Kamerani ishlatish uchun internet html5-qrcode kutubxonasini yuklashga kerak bo‘ladi.

ISHLATISH:
- Avval “Mahsulot qo‘shish” bo‘limida nom, barcode va qadoq miqdorini kiriting.
- Masalan Sobachka №5, barcode 123456789, qadoqda 1000 dona.
- “Skaner” bo‘limida Chiqim yoki Kirimni tanlang.
- Qadoqlar sonini belgilang va kamerani yoqing.
- Har skan qadoq miqdorini avtomatik hisoblaydi.
- “Qoldiq” va “Tarix” bo‘limlarida natijani ko‘rasiz.

MUHIM:
- Bu hozircha boshlang‘ich lokal versiya. Ma’lumotlar faqat shu telefon ichidagi data.json faylida.
- Telefon xotirasini tozalashdan oldin telefon_ombor/data.json faylidan nusxa oling.
- Bir xil kodni 2.5 soniya ichida qayta o‘qish takroriy skan sifatida bloklanadi.
- Mahsulotning har bir qadoq kodi alohida bo‘lishi kerak. Agar dona kodi ham bo‘lsa, keyingi bosqichda qo‘shamiz.
