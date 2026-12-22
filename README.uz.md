# Yukla: video va subtitr yuklagich

[English](README.md) | [Русский](README.ru.md)

Windows'dagi Chrome, Edge va Brave uchun bepul extension. Video, audio va subtitrni sifatini tushirmasdan yuklaydi, har bir variantning bitreytini ko'rsatadi. Ro'yxatdan o'tish, yuklash limiti va reklama yo'q. Interfeys o'zbek, ingliz va rus tillarida.

## O'rnatish

1. Papkani doim turadigan joyga oching. Windows zip faylni bloklagan bo'lsa, avval uning Properties oynasida **Unblock** ni belgilang.
2. `INSTALL.bat` faylini ikki marta bosing. Admin huquqi kerak emas. U kompyuteringizda kichik yordamchi dasturni yig'adi, `yt-dlp`, `ffmpeg` va `deno` bo'lmasa, `winget` orqali o'rnatadi.
3. `chrome://extensions` sahifasini oching va **Developer mode** ni yoqing.
4. **Load unpacked** ni bosib, `extension` papkasini tanlang.

Yangilash uchun fayllarni almashtirib, `INSTALL.bat` ni qayta ishga tushiring: Yukla oynasini keyingi ochganingizda o'zi qayta ishga tushadi. Papkani keyin ko'chirsangiz, 2 va 4-qadamlarni takrorlang. O'chirish: `INSTALL.bat -Remove`, keyin extensionni brauzerdan olib tashlang.

## Android

Chrome extension'larini qabul qiladigan brauzerlar (Quetta, Lemur, Kiwi va boshqalar) uchun alohida paket bor. Unga yordamchi dastur kerak emas: birlashtirish, aylantirish va kesish brauzerning o'zida bajariladi.

1. `node mobile/build.mjs <yangi papka>` ni ishga tushirib, shu papka **ichidagilarni** zip qiling.
2. Telefon brauzerida extension'lar sahifasini oching, developer mode'ni yoqing va zip'ni yuklang.

Kompyuter versiyasidan farqi: YouTube videosi sahifadagi pleyerdan yig'iladi, shuning uchun sahifani yopmang; butun pleylist yuklanmaydi; video ichidagi subtitr WebVTT turida, uni hamma pleyer ham ko'rsatmaydi.

## Foydalanish

- **Alt+Y** oynani ochadi, **Alt+Shift+Y** sahifadagi videoni darhol eng yuqori sifatda yuklaydi. Sichqonchaning o'ng tugmasida ham shu buyruq bor.
- **Video**: barcha variantlar kodeki va bitreyti bilan yoki har bir sifatning faqat eng yaxshisi. YouTube'da va pleyeri oqimni yuklagan saytlarda ro'yxat darhol chiqadi. MP4, MKV, WebM, MOV, qayta kodlashsiz. Kesish, video ichiga subtitr, audio tili, butun pleylist.
- **Audio**: asl holida, MP3 320k, M4A, Opus, FLAC, WAV.
- **Subtitr**: SRT, VTT, matn, matn + vaqt, ASS, LRC, CSV, JSON. Sevimli tillar oldindan belgilanadi, yuklashdan oldin istalganini o'chirish yoki boshqasini yoqish mumkin. Ikki tilni bitta faylga birlashtirsa bo'ladi.
- **Video ijro bo'layotganda**: kadrni saqlash, kichik oyna, ijro tezligi.
- Havola maydoniga qo'yilgan **bir nechta havola** navbatga tushadi.
- **Ko'rinish**: 19 ta mavzu va o'z mavzungiz, o'z rasmingiz orqa fonda, kompyuterdagi istalgan shrift, suyuq yoki xira shisha.
- **Video ustidagi tugma**: boshida o'chiq, Sozlamalar, Umumiy bo'limida yoqiladi.

Sayt rad etsa, Yukla sahifadagi oqimni, keyin sahifa pleyerini sinaydi. Subtitr topilmasa, pleyerda CC tugmasini yoqing. Sayt ishlamay qolsa: Sozlamalar, Umumiy, Yuklagich, Yangilash.

## Cheklovlar

- DRM bilan himoyalangan videolar (Netflix, Disney+, Spotify va shu kabilar) yuklanmaydi.
- Jonli efir yozib olinmaydi.
- Faqat yuklashga haqqingiz bor kontentni yuklang.

## Maxfiylik

Yukla hech narsa yig'maydi, serveri yo'q. Barcha saytlarga ruxsat ochiq sahifadagi videoni topish uchun kerak. "Brauzer sessiyasi" ixtiyoriy: saytning cookie'lari faqat kompyuteringizdagi yordamchiga beriladi, vaqtinchalik fayl keyin o'chiriladi.
