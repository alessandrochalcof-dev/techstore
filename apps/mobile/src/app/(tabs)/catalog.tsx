import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { catalogApi, catalogKeys, nextPage, type ProductFilters } from '../../catalog/api';
import { ProductCard } from '../../catalog/ProductCard';
import { useDebounced } from '../../lib/useDebounced';
import { EmptyState, ErrorState, LoadingState } from '../../ui/components';
import { colors, space } from '../../ui/theme';

/** Catálogo: búsqueda (nombre, marca o SKU), filtro por categoría y scroll infinito. */
export default function CatalogScreen() {
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState('');
  const q = useDebounced(search);
  const filters: ProductFilters = { q, category };

  const categories = useQuery({ queryKey: catalogKeys.categories, queryFn: catalogApi.categories });
  const products = useInfiniteQuery({
    queryKey: catalogKeys.list(filters),
    queryFn: ({ pageParam }) => catalogApi.list(filters, pageParam),
    initialPageParam: 1,
    getNextPageParam: nextPage,
  });
  const items = products.data?.pages.flatMap((p) => p.items) ?? [];

  const header = (
    <View style={styles.filters}>
      <TextInput
        value={search}
        onChangeText={setSearch}
        placeholder="Nombre, marca o SKU…"
        placeholderTextColor={colors.subtle}
        accessibilityLabel="Buscar productos"
        testID="catalog-search"
        returnKeyType="search"
        autoCorrect={false}
        maxLength={100}
        style={styles.search}
      />
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.chips}
      >
        {['', ...(categories.data ?? [])].map((c) => (
          <Pressable
            key={c || 'all'}
            accessibilityRole="button"
            accessibilityState={{ selected: category === c }}
            onPress={() => setCategory(c)}
            style={[styles.chip, category === c && styles.chipOn]}
          >
            <Text style={[styles.chipText, category === c && styles.chipTextOn]}>
              {c ? c[0].toUpperCase() + c.slice(1) : 'Todas'}
            </Text>
          </Pressable>
        ))}
      </ScrollView>
    </View>
  );

  return (
    <FlatList
      data={items}
      keyExtractor={(p) => p.id}
      renderItem={({ item }) => <ProductCard product={item} />}
      ListHeaderComponent={header}
      contentContainerStyle={styles.list}
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="on-drag"
      onEndReachedThreshold={0.5}
      onEndReached={() => {
        if (products.hasNextPage && !products.isFetchingNextPage) void products.fetchNextPage();
      }}
      refreshControl={
        <RefreshControl
          refreshing={products.isRefetching && !products.isFetchingNextPage}
          onRefresh={() => void products.refetch()}
          colors={[colors.primary]}
        />
      }
      ListEmptyComponent={
        products.isPending ? (
          <LoadingState text="Cargando productos…" />
        ) : products.isError ? (
          <ErrorState error={products.error} onRetry={() => void products.refetch()} />
        ) : (
          <EmptyState text="No hay productos que coincidan con la búsqueda." />
        )
      }
      ListFooterComponent={
        products.isFetchingNextPage ? (
          <ActivityIndicator style={{ margin: space.lg }} color={colors.primary} />
        ) : products.isFetchNextPageError ? (
          <ErrorState error={products.error} onRetry={() => void products.fetchNextPage()} />
        ) : undefined
      }
    />
  );
}

const styles = StyleSheet.create({
  list: { padding: space.lg, gap: space.md, flexGrow: 1 },
  filters: { gap: space.md, marginBottom: space.xs },
  search: {
    minHeight: 48,
    borderWidth: 1,
    borderColor: '#cbd5e1',
    borderRadius: 8,
    paddingHorizontal: space.md,
    fontSize: 16,
    backgroundColor: colors.white,
    color: colors.text,
  },
  chips: { gap: space.sm },
  chip: {
    minHeight: 36,
    justifyContent: 'center',
    paddingHorizontal: space.md,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.white,
  },
  chipOn: { backgroundColor: colors.primary, borderColor: colors.primary },
  chipText: { color: colors.muted, fontSize: 14 },
  chipTextOn: { color: colors.white, fontWeight: '600' },
});
