// Remote "mfeCatalog": expone ./App y consume los componentes de UI que expone el Shell.
const path = require('node:path');
const HtmlWebpackPlugin = require('html-webpack-plugin');
const { DefinePlugin, container } = require('webpack');
const deps = require('./package.json').dependencies;

const API_URL = process.env.API_URL ?? 'https://localhost/api';
const SHELL_URL = process.env.SHELL_URL ?? 'https://localhost';
// Se sirve detrás del WAF bajo el mismo origen que el Shell: https://localhost/mfe/catalog/
const PUBLIC_PATH = process.env.PUBLIC_PATH ?? '/mfe/catalog/';
const singleton = (name) => ({ singleton: true, requiredVersion: deps[name] });

module.exports = (_env, argv) => ({
  entry: './src/index.ts',
  devtool: argv.mode === 'production' ? false : 'eval-cheap-module-source-map',
  output: {
    path: path.resolve(__dirname, 'dist'),
    publicPath: PUBLIC_PATH,
    filename: '[name].[contenthash].js',
    uniqueName: 'mfeCatalog',
    clean: true,
  },
  resolve: { extensions: ['.tsx', '.ts', '.js'] },
  module: {
    rules: [
      {
        test: /\.tsx?$/,
        loader: 'ts-loader',
        options: { transpileOnly: true },
        exclude: /node_modules/,
      },
      { test: /\.css$/, use: ['style-loader', 'css-loader', 'postcss-loader'] },
    ],
  },
  plugins: [
    new container.ModuleFederationPlugin({
      name: 'mfeCatalog',
      filename: 'remoteEntry.js',
      exposes: { './App': './src/App.tsx' },
      remotes: { shell: `shell@${SHELL_URL}/remoteEntry.js` },
      shared: {
        react: singleton('react'),
        'react-dom': singleton('react-dom'),
        'react-router-dom': singleton('react-router-dom'),
        '@tanstack/react-query': singleton('@tanstack/react-query'),
        // Lo provee siempre el Shell (import: false): el remote no trae su propia copia.
        '@techstore/session': { singleton: true, import: false, requiredVersion: false },
      },
    }),
    new DefinePlugin({ __API_URL__: JSON.stringify(API_URL) }),
    new HtmlWebpackPlugin({ template: './public/index.html', title: 'TechStore · Catálogo' }),
  ],
  devServer: {
    port: 3001,
    historyApiFallback: true,
    headers: { 'Access-Control-Allow-Origin': '*' },
  },
});
