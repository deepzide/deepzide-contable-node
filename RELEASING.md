# Cómo se publica una versión

La publicación en npm la hace el workflow `release.yml` al subir un tag `v*`, con **Trusted Publishing**: GitHub y npm se reconocen sin tokens, y npm muestra en la página del paquete que se construyó desde este repo (*provenance*).

npm solo deja configurar Trusted Publishing sobre un paquete que ya existe, así que **la primera versión se publica a mano**, una sola vez.

## Una sola vez

### 1. La organización y el environment

- En npm, la organización `deepzide` (ya creada). En **Members** conviene que una cuenta de DeepZide sea *owner*, además del autor.
- En GitHub, en el repo (lo hace un administrador): **Settings → Environments → New environment** `npm`. Recomendado: en *Deployment protection rules*, exigir la aprobación de un responsable antes de publicar.

### 2. La primera publicación, a mano

Desde una copia limpia de `main`, con el CI en verde:

```bash
npm ci
```

```bash
npm test
```

```bash
npm login
```

```bash
npm publish --access public --tag next
```

- `npm login` abre el navegador; npm pide el código del 2FA al publicar.
- `--tag next` porque `1.0.0-rc.1` es una versión candidata: `npm install @deepzide/contable` no la instala hasta que haya una versión estable (se instala con `@next`). Una versión estable se publica sin `--tag`.
- `prepublishOnly` construye `dist/` antes de publicar.

### 3. El publicador de confianza

En **npmjs.com/package/@deepzide/contable → Settings → Trusted Publisher → GitHub Actions**:

| Campo | Valor |
|---|---|
| Organization or user | `deepzide` |
| Repository | `deepzide-contable-node` |
| Workflow filename | `release.yml` |
| Environment name | `npm` |

En la misma página, en **Publishing access**, elegir **Require two-factor authentication and disallow tokens**: desde ahí solo publica este workflow (o una persona con 2FA), nunca un token robado.

## Cada versión, después de la primera

1. Subir la versión en `package.json` (`npm version 1.0.0 --no-git-tag-version`) y en `src/version.ts` (`VERSION`); el workflow falla si no coinciden con el tag (y `test/package.test.ts`, si no coinciden entre sí).
2. Anotar los cambios en `CHANGELOG.md`.
3. Commit en `main` con el CI en verde.
4. Crear y subir el tag:

   ```bash
   git tag v1.0.0
   git push origin v1.0.0
   ```

5. El workflow corre las pruebas y, si el environment `npm` pide aprobación, espera a que alguien la dé en **Actions**. Después publica en https://www.npmjs.com/package/@deepzide/contable: una versión con guion (`1.1.0-rc.1`) va a `next`; una estable, a `latest`.

Una versión publicada en npm no se puede reemplazar: un error se corrige con una versión nueva (`npm deprecate` marca la mala).
