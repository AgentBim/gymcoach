import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { fileURLToPath } from 'node:url'
import { readFileSync } from 'node:fs'
const fixture = name => fileURLToPath(new URL('./' + name, import.meta.url))
export default defineConfig({
  plugins: [{
    name: 'fictional-floor-fixture',
    enforce: 'pre',
    transformIndexHtml(html) { return html.replace('<!-- APP_THEME -->', readFileSync(fixture('../../index.html'), 'utf8').match(/<style>[\s\S]*?<\/style>/)[0]) },
    resolveId(source) {
      if (/(^|\/)(useAthletePortal|useWorkoutPreview|useAthleteAuth|supabase)(\.[jt]sx?)?$/.test(source)) return fixture('mocks.js')
    },
  }, react()],
})
