FROM node:20-alpine AS build
WORKDIR /app
# Prisma engine ต้องการ OpenSSL ที่ "generate time" เพื่อตรวจจับ binaryTarget ที่ถูกต้อง
# (linux-musl-openssl-3.0.x) — ถ้าไม่มี OpenSSL ตอน generate มันจะ fallback ไปที่
# engine เปล่า ๆ "linux-musl" ซึ่งต้องการ libssl.so.1.1 ที่ Alpine รุ่นใหม่ไม่มีให้แล้ว
# (ใช้ OpenSSL 3.x เป็นค่าเริ่มต้น) ทำให้ runtime พังด้วย
# PrismaClientInitializationError: libssl.so.1.1: No such file or directory
RUN apk add --no-cache openssl
COPY package*.json ./
COPY prisma ./prisma
RUN npm install
COPY . .
RUN npx prisma generate && npm run build

FROM node:20-alpine
WORKDIR /app
# runtime stage ต้องมี libssl.so.3 ด้วยเช่นกัน ไม่ใช่แค่ build stage (เป็นคนละ image กัน)
RUN apk add --no-cache openssl
COPY --from=build /app/package.json ./package.json
COPY --from=build /app/dist ./dist
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/prisma ./prisma
# ต้อง copy package.json มาด้วย (ไม่ใช่แค่ dist/node_modules/prisma) เพราะ "npm run <script>"
# เช่น `npm run prisma:seed` ที่ใช้ตอน seed ข้อมูลครั้งแรก ต้องอ่าน scripts จาก package.json
# — CMD หลักของ container (node dist/main.js) ไม่ได้ใช้ npm เลยเพิ่ง require ไฟล์นี้ตอน
# `docker compose exec api npm run ...` ของ Admin เท่านั้น
EXPOSE 4000
CMD ["node", "dist/main.js"]
