# Yukla: video, subtitr, manga va rasm yuklagich

[English](README.md) | [Русский](README.ru.md)

Windows'dagi Chrome, Edge va Brave uchun bepul extension. Video, audio va subtitrni sifatini tushirmasdan yuklaydi, har bir variantning bitreytini ko'rsatadi. Ro'yxatdan o'tish, yuklash limiti va reklama yo'q. Manga, manhwa va rasmlarni ham asl faylida saqlaydi. Interfeys o'zbek, ingliz va rus tillarida.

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

Kompyuter versiyasidan farqi: YouTube videosi sahifadagi pleyerdan yig'iladi, shuning uchun sahifani yopmang; pleylistdan videolarni belgilab olasiz, har biri o'z varag'ida ijro etiladi; video ichidagi subtitr WebVTT turida, uni hamma pleyer ham ko'rsatmaydi. Manga va rasm kompyuterdagidek ishlaydi; sahifama-sahifa o'qilishi kerak bo'lgan bob yangi varaqda ochiladi, Yukla sizni qaytarguncha o'sha varaqda turing.

## Foydalanish

- **Alt+Y** oynani ochadi, **Alt+Shift+Y** sahifadagi videoni darhol eng yuqori sifatda yuklaydi. Sichqonchaning o'ng tugmasida ham shu buyruq bor.
- **Video**: barcha variantlar kodeki va bitreyti bilan yoki har bir sifatning faqat eng yaxshisi. YouTube'da va pleyeri oqimni yuklagan saytlarda ro'yxat darhol chiqadi. MP4, MKV, WebM, MOV, qayta kodlashsiz. Kesish, video ichiga subtitr, audio tili, butun pleylist. Kesish joyini ijro bo'layotgan videodan yoki uning boblaridan olsa bo'ladi, videoni har bob alohida fayl qilib bo'lish ham mumkin. YouTube'da homiy reklamasi kesib tashlanadi (joylari [SponsorBlock](https://sponsor.ajay.app) bazasidan olinadi).
- **Ro'yxatlar**: pleylist, kanal yoki ko'p videoli sahifada "Tanlab yuklash" ni bosing, keraklisini belgilang va MP4 yoki MP3 qilib oling. Avval yuklanganlari belgilangan bo'ladi, shuning uchun yangi video va yangi boblarni bir bosishda tanlaysiz.
- **Audio**: asl holida, MP3 320k, M4A, Opus, FLAC, WAV.
- **Subtitr**: SRT, VTT, matn, matn + vaqt, ASS, LRC, CSV, JSON. Sevimli tillar oldindan belgilanadi, yuklashdan oldin istalganini o'chirish yoki boshqasini yoqish mumkin. Ikki tilni bitta faylga birlashtirsa bo'ladi. Subtitrni oynaning o'zida o'qish, ichidan qidirish va satrni bosib videoni o'sha joyga o'tkazish mumkin.
- **Manga va manhwa**: seriya yoki bob sahifasini oching, Manga bo'limida boblar ro'yxati chiqadi. Keraklisini belgilang yoki `1-20, 25` kabi oraliq yozing, keyin CBZ, PDF, EPUB, ZIP yoki alohida rasmlar qilib oling: har bob alohida yoki hammasi bitta faylda. Sayt bergan fayl baytma-bayt saqlanadi; PDF ichida JPEG va ko'p PNG sahifalar o'zgarmaydi, qolganlari yo'qotishsiz joylanadi. EPUB elektron kitoblar uchun: har betda bitta rasm, uzun lentalar rasmlar orasidan kesiladi, xohlasangiz o'ngdan chapga o'qiladi. Yukla ma'lum saytlarga bog'lanmagan: u sahifani, skriptlarini o'qiydi, bu yetmasa, bobni kichik oynada oxirigacha ko'rib chiqadi. To'xtagan yuklash o'sha bobdan davom etadi, olinmagan sahifa esa doim aytiladi.
- **Rasm**: sahifadagi barcha rasmlar o'lchami bilan. Tanlab yoki hammasini alohida, ZIP, PDF yoki CBZ qilib olasiz. Yukla har bir kichik rasmning kattaroq nusxasini qidiradi. Sichqonchaning o'ng tugmasida ham "Rasmni asl sifatda yuklash" bor.
- **Video ijro bo'layotganda**: kadrni saqlash, kichik oyna, ijro tezligi.
- Havola maydoniga qo'yilgan **bir nechta havola** navbatga tushadi.
- **Ko'rinish**: 20 ta mavzu va o'z mavzungiz, o'z rasmingiz orqa fonda, kompyuterdagi istalgan shrift, suyuq yoki xira shisha.
- **Tezlik chegarasi** va fayl nomiga muallifni qo'shish: Sozlamalar, Umumiy.
- **Video ustidagi tugma**: boshida o'chiq, Sozlamalar, Umumiy bo'limida yoqiladi.

Sayt rad etsa, Yukla sahifadagi oqimni, keyin sahifa pleyerini sinaydi. Subtitr topilmasa, pleyerda CC tugmasini yoqing. Sayt ishlamay qolsa: Sozlamalar, Umumiy, Yuklagich, Yangilash.

## Cheklovlar

- DRM bilan himoyalangan videolar (Netflix, Disney+, Spotify va shu kabilar) yuklanmaydi.
- Jonli efir yozib olinmaydi.
- Sahifalarini aralashtirib beradigan yoki faqat pul to'laganga ko'rsatadigan manga saytlari ochib berilmaydi. Sayt robot emasligingizni tekshirsa, ochilgan oynada o'zingiz javob berasiz, yuklash keyin davom etadi.
- Faqat yuklashga haqqingiz bor kontentni yuklang.

## Maxfiylik

Yukla hech narsa yig'maydi, serveri yo'q. Barcha saytlarga ruxsat ochiq sahifadagi videoni topish uchun kerak. "Brauzer sessiyasi" ixtiyoriy: saytning cookie'lari faqat kompyuteringizdagi yordamchiga beriladi, vaqtinchalik fayl keyin o'chiriladi. "Yuklangan" belgilari faqat brauzeringizda turadi, ularni Sozlamalar, Umumiy bo'limida tozalash mumkin. Homiy reklamasini kesishni yoqsangiz, video haqida SponsorBlock'dan so'raladi.
