// Shell (host de Module Federation). Las URLs se fijan en build: API_URL apunta solo a Kong.
const path = require('node:path');
const HtmlWebpackPlugin = require('html-webpack-plugin');
const { DefinePlugin, container } = require('webpack');
const deps = require('./package.json').dependencies;

const API_URL = process.env.API_URL ?? 'http://localhost:8000/api';
const MFE_CATALOG_URL = process.env.MFE_CATALOG_URL ?? 'http://localhost:3001';
const singleton = (name) => ({ singleton: true, requiredVersion: deps[name] });

module.exports = (_env, argv) => ({
  entry: './src/index.ts',
  devtool: argv.mode === 'production' ? false : 'eval-cheap-module-source-map',
  output: {
    path: path.resolve(__dirname, 'dist'),
    publicPath: 'auto',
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
      remotes: { mfeCatalog: `mfeCatalog@${MFE_CATALOG_URL}/remoteEntry.js` },
      // El Shell también es remote: expone la librería de UI para que otros MFEs la consuman.
      exposes: { './ui': '@techstore/ui' },
      shared: {
        react: singleton('react'),
        'react-dom': singleton('react-dom'),
        'react-router-dom': singleton('react-router-dom'),
        '@tanstack/react-query': singleton('@tanstack/react-query'),
      },
    }),
    new DefinePlugin({ __API_URL__: JSON.stringify(API_URL) }),
    new HtmlWebpackPlugin({ template: './public/index.html', title: 'TechStore' }),
  ],
  devServer: { port: 3000, historyApiFallback: true },
});
