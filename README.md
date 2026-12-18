# 1stShop App template

This branch builds a merchant's own iOS / Android app from the 1stShop overseas storefront. It is published automatically by the platform. Don't fork or edit it.

## How merchants use it

1. In the 1stShop admin, open **System settings → Mobile App**, fill in the app info and generate a build key.
2. Create a **private** GitHub repository and add the two workflow files shown on that page to `.github/workflows/`. They call the reusable workflows in this repository:
   - `1stapp/1stshop-h5-release/.github/workflows/android.yml@app`
   - `1stapp/1stshop-h5-release/.github/workflows/ios.yml@app`
   - `1stapp/1stshop-h5-release/.github/workflows/android-key.yml@app`
3. Add the secrets listed on that page, then run **Build App** from the Actions tab.

Every build uses the latest version of this branch, so platform updates are picked up automatically.

Full guide: the 1stShop Help Center, “Publish your store as an app”.
