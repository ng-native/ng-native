/**
 * The benchmark screen in plain React Native: the same tree as the ng-native side, written the
 * obvious way, with `useState`, a key per row and `StyleSheet.create`, and nothing memoised.
 *
 * `createElement` rather than JSX so the file needs no JSX setting in this project's TypeScript and
 * Metro config; JSX compiles to exactly these calls, so nothing in the comparison turns on it.
 */
import { createElement, useEffect, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { SELECTED, TINTS, runClient, type Row } from '../workload.ts';

const styles = StyleSheet.create({
  page: { flex: 1, padding: 12, backgroundColor: '#000000' },
  header: { color: '#ffffff', fontSize: 13, marginBottom: 8 },
  list: { flex: 1 },
  row: {
    flexDirection: 'row',
    paddingVertical: 6,
    paddingHorizontal: 10,
    borderRadius: 8,
    marginBottom: 4,
  },
  tint0: { backgroundColor: TINTS[0] },
  tint1: { backgroundColor: TINTS[1] },
  tint2: { backgroundColor: TINTS[2] },
  selected: { backgroundColor: SELECTED },
  id: { width: 60, color: '#8e8e93', fontSize: 12 },
  label: { color: '#e5e5ea', fontSize: 12 },
});

const tints = [styles.tint0, styles.tint1, styles.tint2];

export function Bench(): unknown {
  const [rows, setRows] = useState<readonly Row[]>([]);
  const [selected, setSelected] = useState<number | null>(null);

  useEffect(() => {
    void runClient({
      app: 'react-native',
      render: (state) => {
        setRows(state.rows);
        setSelected(state.selected);
      },
      // iOS has no API for an app to end itself; the harness terminates it with simctl.
      quit: () => {},
    });
  }, []);

  return createElement(
    SafeAreaProvider,
    null,
    createElement(
      SafeAreaView,
      { style: styles.page },
      createElement(Text, { style: styles.header }, 'react-native benchmark'),
      createElement(
        ScrollView,
        { style: styles.list },
        rows.map((row) =>
          createElement(
            View,
            {
              key: row.id,
              style: [styles.row, row.id === selected ? styles.selected : tints[row.id % 3]],
            },
            createElement(Text, { style: styles.id }, row.id),
            createElement(Text, { style: styles.label }, row.label),
          ),
        ),
      ),
    ),
  );
}
