# Ombor Pro (React)

Ishga tushirish (tayyor `public/` allaqachon yig'ilgan — build shart emas):

    npm install
    npm start            # http://localhost:3000

Frontendni o'zgartirmoqchi bo'lsangiz (`client/src/**`):

    npm run build        # public/app.js va app.css qayta yig'iladi
    npm run dev          # o'zgarishni kuzatib turadi

Render: Build `npm install`, Start `npm start`. Ma'lumot uchun DATABASE_URL (Postgres) qo'ying.
`postgres.js` ishlatilmaydi — jonli backend faqat `server.js`.
