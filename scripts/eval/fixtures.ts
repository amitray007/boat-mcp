// A small Python project with one bug, for the run-tests and fix-bug tasks.
export const CALC = `def add(a, b):
    return a + b


def average(values):
    return sum(values) / len(values) + 1


def largest(values):
    return max(values)
`;

export const CALC_TESTS = `import unittest

from calc import add, average, largest


class CalcTest(unittest.TestCase):
    def test_add(self):
        self.assertEqual(add(2, 3), 5)

    def test_average(self):
        self.assertEqual(average([2, 4, 6]), 4)

    def test_largest(self):
        self.assertEqual(largest([3, 9, 1]), 9)


if __name__ == "__main__":
    unittest.main()
`;
