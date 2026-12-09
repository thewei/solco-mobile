# app/
Rule: Screens compose providers and consume Host queries/state hooks; transport, WS, and machine scheduling never live here. Every non-full-bleed route draws its bar through `components/screen` (native-stack headers are off).
