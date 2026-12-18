import { existsSync } from "node:fs"
import { registerHooks } from "node:module"
import { fileURLToPath, pathToFileURL } from "node:url"

registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context)
    } catch (error) {
      if (
        (specifier.startsWith(".") || specifier.startsWith("file:")) &&
        specifier.endsWith(".js") &&
        context.parentURL
      ) {
        const candidateUrl = new URL(specifier.replace(/\.js$/, ".ts"), context.parentURL)
        if (existsSync(fileURLToPath(candidateUrl))) {
          return nextResolve(pathToFileURL(fileURLToPath(candidateUrl)).href, context)
        }
      }
      throw error
    }
  },
})
