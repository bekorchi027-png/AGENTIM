# Agentim

Shaxsiy AI agentingizni bir necha daqiqada ishga tushiring: saytga ro'yxatdan o'ting, Telegram bot tokeni va bepul AI kalitini qo'ying, bot darhol ishlay boshlaydi.

## Imkoniyatlar

- **Telegram bot va sayt ichidagi chat**, bitta agent ikkalasida ham ishlaydi.
- **Hujjatlar yaratadi:** DOCX, PPTX, XLSX, PDF. Standart bezak: Times New Roman 14, 1,5 interval; foydalanuvchi o'z talablarini aytsa, shularga amal qiladi.
- **Fayllarni o'qiydi:** PDF, Word, rasmlar; ovozli xabarlarni tushunadi.
- **Xotira:** suhbatni eslab qoladi, xohlagan payt tozalanadi.
- **Rasm yaratadi:** Pollinations (bepul), Cloudflare yoki Gemini orqali.
- **MCP serverlar:** tashqi xizmatlarni ulash (masalan, ElevenLabs).
- **Tillar:** o'zbekcha javob beradi, rus yoki ingliz tilida yozilsa shu tilda.
- **Bepul AI:** Google Gemini (standart), Groq, OpenRouter yoki OpenAI'ga mos boshqa xizmat.

## Xavfsizlik

- Bot tokeni va AI kalitlari bazada AES-256-GCM bilan shifrlangan holda saqlanadi.
- Barcha maxfiy sozlamalar faqat muhit o'zgaruvchilarida (environment variables) turadi, kodda emas.
- Telegram webhook maxfiy token bilan tekshiriladi, takroriy xabarlar e'tiborsiz qoldiriladi.

## O'rnatish (Render + Firebase, bepul)

1. **Firebase:** console.firebase.google.com da loyiha oching (Spark tarifi), Firestore bazasini **Production mode** da yarating.
2. **Kalit:** Project settings → Service accounts → *Generate new private key*. Yuklangan JSON faylni hech kimga bermang va GitHub'ga qo'ymang.
3. **Render:** render.com da *New → Blueprint* ni tanlab, shu repozitoriyni ulang. `render.yaml` bepul xizmatni o'zi sozlaydi, `ENC_KEY` va `SESSION_SECRET` ni o'zi yaratadi.
4. **Sozlama:** Render'da `FIREBASE_SERVICE_ACCOUNT` o'zgaruvchisiga JSON fayl ichidagini to'liq qo'ying.
5. Sayt ochilgach, ro'yxatdan o'ting va **Qo'llanma** sahifasidagi qadamlar bo'yicha botingizni ulang.

Render'ning bepul tarifida sayt 15 daqiqa ishlatilmasa uxlab qoladi: shundan keyingi birinchi xabarga javob taxminan bir daqiqa kech keladi, xabarlar yo'qolmaydi.

## O'z kompyuteringizda ishga tushirish

```
npm install
cp .env.example .env   # qiymatlarni to'ldiring
node --env-file=.env server.js
```

## Litsenziya

MIT. Batafsil: [LICENSE](LICENSE). `fonts/` papkasidagi DejaVu shriftlari o'z litsenziyasiga ega.
