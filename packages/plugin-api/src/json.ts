/** Tudo que passa entre plugin e app é JSON, para funcionar em qualquer linguagem. */
export type Json = string | number | boolean | null | Json[] | { [key: string]: Json };
