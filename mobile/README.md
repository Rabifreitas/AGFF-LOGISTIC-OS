# MOBI LOG — app do motorista (Android)

App nativa (Expo SDK 57 / React Native) para motoristas do Frete Imediato. Usa a API `/api/mobile/v1` do
mesmo servidor Next.js; não tem lógica de negócio própria.

- **Sessão**: `POST /auth/login` (email, password e código MFA se activo) devolve um token `mlm_…` válido
  30 dias, guardado no `SecureStore`. O servidor guarda só o SHA-256. Logout, troca de password, activação
  de MFA ou suspensão revogam o token.
- **Online**: pede localização "Sempre" e inicia um serviço em primeiro plano (`expo-location` +
  `expo-task-manager`) que envia o GPS a cada ~15 s para `POST /driver/location`. A resposta indica a oferta
  pendente e a app toca um alerta local (canal `offers`, som + vibração), mesmo com o ecrã bloqueado.
  Não é preciso Firebase.
- **Sem rede**: a última posição fica guardada e é reenviada na leitura seguinte, se tiver menos de 2 minutos
  (o despacho usa-a como posição actual); o ecrã mostra os últimos dados conhecidos com a hora.

## Desenvolvimento

```bash
cd mobile
npm install
npm run typecheck
npx expo start          # com um telemóvel Android em modo de programador
```

O servidor usado está em `app.json` → `expo.extra.apiUrl` (por omissão o piloto `https://mobilog-os.vercel.app`).

## APK

Requer JDK 17 e o Android SDK (`ANDROID_HOME`).

```bash
npx expo prebuild --platform android --clean
cd android && ./gradlew assembleRelease
# android/app/build/outputs/apk/release/app-release.apk
```

O APK do piloto é assinado com a chave de depuração do modelo Expo. Antes da Google Play é preciso uma chave
de produção própria (guardada fora do repositório).
