import { Redirect } from 'expo-router';

/** Inicio: el catálogo es público (como en la web); las pestañas piden login donde hace falta. */
export default function Index() {
  return <Redirect href="/catalog" />;
}
