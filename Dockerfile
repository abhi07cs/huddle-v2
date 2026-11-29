FROM node:22-slim
WORKDIR /app
COPY package.json ./
RUN npm install --omit=dev --ignore-scripts
COPY server ./server
COPY src ./src
ENV PORT=8080
EXPOSE 8080
CMD ["node", "server/signaling.js"]
