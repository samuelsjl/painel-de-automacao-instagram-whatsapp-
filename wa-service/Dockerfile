FROM node:20-slim
WORKDIR /app
COPY package.json package-lock.json* ./
RUN npm install --omit=dev
COPY server.mjs ./
# O disco persistente (volume) deve ser montado em /app/wa-auth no
# Railway/Fly.io — é onde vivem as credenciais da identidade do WhatsApp.
VOLUME ["/app/wa-auth"]
ENV PORT=3001
EXPOSE 3001
CMD ["node", "server.mjs"]
