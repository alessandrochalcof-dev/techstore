// Shell (host de Module Federation). Las URLs se fijan en build; todo va por el WAF (mismo origen).
const path = require('node:path');
const HtmlWebpackPlugin = require('html-webpack-plugin');
const { DefinePlugin, container } = require('webpack');
const deps = require('./package.json').dependencies;

const API_URL = process.env.API_URL ?? 'https://localhost/api';
const KEYCLOAK_REALM_URL =
  process.env.KEYCLOAK_REALM_URL ?? 'https://localhost:8180/realms/techstore';
// Remotes bajo el mismo origen (WAF): sin contenido mixto ni CORS.
const MFE_CATALOG_URL = process.env.MFE_CATALOG_URL ?? 'https://localhost/mfe/catalog';
const MFE_CART_URL = process.env.MFE_CART_URL ?? 'https://localhost/mfe/cart';
const MFE_ORDERS_URL = process.env.MFE_ORDERS_URL ?? 'https://localhost/mfe/orders';
const singleton = (name) => ({ singleton: true, requiredVersion: deps[name] });

module.exports = (_env, argv) => ({
  entry: './src/index.ts',
  devtool: argv.mode === 'production' ? false : 'eval-cheap-module-source-map',
  output: {
    path: path.resolve(__dirname, 'dist'),
    // Host: rutas absolutas para que los enlaces profundos (/cart/checkout) carguen los bundles.
    publicPath: '/',
    filename: '[name].[contenthash].js',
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
      name: 'shell',
      filename: 'remoteEntry.js',
      remotes: {
        mfeCatalog: `mfeCatalog@${MFE_CATALOG_URL}/remoteEntry.js`,
        mfeCart: `mfeCart@${MFE_CART_URL}/remoteEntry.js`,
        mfeOrders: `mfeOrders@${MFE_ORDERS_URL}/remoteEntry.js`,
      },
      // El Shell también es remote: expone la librería de UI para que otros MFEs la consuman.
      exposes: { './ui': '@techstore/ui' },
      shared: {
        react: singleton('react'),
        'react-dom': singleton('react-dom'),
        'react-router-dom': singleton('react-router-dom'),
        '@tanstack/react-query': singleton('@tanstack/react-query'),
        // Sesión, cliente HTTP y eventos: una sola instancia, la que provee el Shell.
        '@techstore/session': { singleton: true, requiredVersion: false },
      },
    }),
    new DefinePlugin({
      __API_URL__: JSON.stringify(API_URL),
      __KEYCLOAK_REALM_URL__: JSON.stringify(KEYCLOAK_REALM_URL),
    }),
    new HtmlWebpackPlugin({ template: './public/index.html', title: 'TechStore' }),
  ],
  devServer: { port: 3000, historyApiFallback: true },
});
