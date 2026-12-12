FROM node:22-alpine

WORKDIR /app

COPY package*.json ./

RUN npm ci --omit=dev

COPY backend ./backend
COPY public ./public

EXPOSE 3000

CMD ["node", "backend/app.js"]
