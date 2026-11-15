FROM node:20-alpine AS build
WORKDIR /app
COPY package*.json ./
RUN npm install
COPY . .
# สำคัญ: next.config.mjs คำนวณปลายทางของ rewrites() (รวมค่า NEXT_PUBLIC_API_BASE_URL)
# ตอน "next build" แล้วฝังผลลัพธ์ไว้ใน .next/routes-manifest.json เป็น static string
# เลย — ไม่ได้อ่าน env var ใหม่ตอน container start อีกต่อไป (ยืนยันด้วยการ build จริง
# แล้วเปิดดู routes-manifest.json เทียบ) ดังนั้น docker-compose.yml's `environment:`
# (ซึ่งมีผลแค่ตอน container รันจริง ไม่ใช่ตอน docker build) อย่างเดียวไม่พอ ต้องส่งค่าผ่าน
# build arg เข้ามาตรงนี้ก่อน "RUN npm run build" ด้วย (ดู docker-compose.yml: build.args)
ARG NEXT_PUBLIC_API_BASE_URL
ENV NEXT_PUBLIC_API_BASE_URL=$NEXT_PUBLIC_API_BASE_URL
RUN npm run build

FROM node:20-alpine
WORKDIR /app
COPY --from=build /app/.next ./.next
COPY --from=build /app/public ./public
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/package.json ./package.json
EXPOSE 3000
CMD ["npm", "run", "start"]
