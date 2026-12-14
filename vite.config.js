import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// base: './' にしておくと、GitHub Pages のリポジトリ名が何でもそのまま動く
export default defineConfig({ plugins: [react()], base: './' });
