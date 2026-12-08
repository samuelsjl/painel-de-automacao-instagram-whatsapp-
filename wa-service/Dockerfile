FROM node:20-slim
WORKDIR /app
COPY package.json package-lock.json* ./
RUN npm install --omit=dev
COPY server.mjs ./
# O disco persistente (volume) deve ser montado em /app/wa-auth no
# Railway/Fly.io — é onde vivem as credenciais da identidade do WhatsApp.
VOLUME ["/app/wa-auth"]
# Sem ENV PORT fixo: a Railway injeta PORT (8080, porta alvo do domínio).
# Se não houver PORT, o server.mjs escuta em 8080 por padrão.
EXPOSE 8080
CMD ["node", "server.mjs"]
