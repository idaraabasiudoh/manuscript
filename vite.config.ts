import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// In-app browsers (Instagram, LinkedIn, Facebook…) often run older web views, so ship syntax they understand.
export default defineConfig({
  plugins: [react()],
  build: { target: ['es2020', 'chrome87', 'safari14', 'firefox78', 'edge88'], cssTarget: ['chrome87', 'safari14'] },
})
